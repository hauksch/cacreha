import type { ExtractChild, ExtractResult } from "./common.ts";
import { detectType, sha256 } from "./detect.ts";
import { extractCsv } from "./extract/csv.ts";
import { extractEml } from "./extract/eml.ts";
import { extractImage } from "./extract/image.ts";
import { extractJson } from "./extract/json.ts";
import { extractMsg } from "./extract/msg.ts";
import { extractPdf } from "./extract/pdf.ts";
import { extractTxt } from "./extract/txt.ts";
import { extractXlsx } from "./extract/xlsx.ts";
import { extractXml } from "./extract/xml.ts";
import { extractZip } from "./extract/zip.ts";
import {
  DEFAULT_INGEST_OPTIONS,
  Errors,
  type IngestIssue,
  type IngestOptions,
  type PartStatus,
  type StBundle,
  type StDoc,
} from "./types.ts";

export interface SourceFile {
  filename: string;
  data: Buffer;
}

interface WalkContext {
  options: Required<IngestOptions>;
  docs: StDoc[];
  manifest: StBundle["manifest"];
  warnings: IngestIssue[];
  errors: IngestIssue[];
  rootCounter: number;
  docCount: number;
  hashToDocId: Map<string, string>;
}

/** Issue codes that are warnings; everything else counts as an error. */
const WARNING_CODES = new Set(["needs_ocr", Errors.charsetUndecodable]);

async function runExtractor(
  type: Exclude<StDoc["type"], "unknown">,
  data: Buffer,
  filename: string,
  options: Required<IngestOptions>,
): Promise<ExtractResult> {
  switch (type) {
    case "eml":
      return extractEml(data, options);
    case "msg":
      return extractMsg(data, options);
    case "pdf":
      return extractPdf(data, options);
    case "xlsx":
      return extractXlsx(data);
    case "csv":
      return extractCsv(data, options);
    case "xml":
      return extractXml(data, options);
    case "json":
      return extractJson(data, options);
    case "txt":
      return extractTxt(data, options);
    case "image":
      return extractImage(data, filename);
    case "zip":
      return extractZip(data, options);
  }
}

async function walk(
  ctx: WalkContext,
  node: SourceFile,
  parentId: string | null,
  index: number,
  depth: number,
  ancestorHashes: Set<string>,
): Promise<string | null> {
  const docId =
    parentId === null
      ? `doc-${String(ctx.rootCounter++).padStart(4, "0")}`
      : `${parentId}.${String(index).padStart(4, "0")}`;
  const hash = sha256(node.data);
  const size = node.data.length;

  const fail = (status: PartStatus, code: string, message: string): void => {
    const issue: IngestIssue = { code, message, docId };
    ctx.errors.push(issue);
    ctx.manifest.push({
      docId,
      filename: node.filename,
      type: "unknown",
      size,
      sha256: hash,
      status,
      detail: code,
    });
  };

  if (size > ctx.options.maxFileBytes) {
    fail(
      "error",
      Errors.sizeLimit,
      `file exceeds size limit (${size} > ${ctx.options.maxFileBytes})`,
    );
    return null;
  }
  if (ctx.docCount >= ctx.options.maxDocs) {
    fail(
      "error",
      Errors.docLimit,
      `document limit (${ctx.options.maxDocs}) reached; part not extracted`,
    );
    return null;
  }
  if (ancestorHashes.has(hash)) {
    const original = ctx.hashToDocId.get(hash);
    fail(
      "error",
      Errors.cycle,
      `byte-identical to ancestor ${original ?? "(unknown)"}; not re-extracted`,
    );
    return null;
  }
  if (depth > ctx.options.maxDepth) {
    fail(
      "error",
      Errors.depthLimit,
      `nesting depth ${depth} exceeds limit ${ctx.options.maxDepth}`,
    );
    return null;
  }

  const detected = detectType(node.data, node.filename);
  if (detected.type === "unknown") {
    fail("unsupported", Errors.unsupportedType, detected.note ?? "unknown content type");
    return null;
  }

  let result: ExtractResult;
  try {
    result = await runExtractor(detected.type, node.data, node.filename, ctx.options);
  } catch (error) {
    // No extractor exception may escape — every failure is a structured error.
    result = {
      sections: [],
      notes: [],
      children: [],
      issues: [
        {
          code: Errors.parseFailed,
          message: `extractor crashed: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }

  const status: PartStatus = result.status ?? "extracted";
  const resultIssues = result.issues ?? [];
  const errorIssues = resultIssues.filter((i) => !WARNING_CODES.has(i.code));
  const hasErrors = errorIssues.length > 0;

  for (const issue of resultIssues) {
    const target = WARNING_CODES.has(issue.code) ? ctx.warnings : ctx.errors;
    target.push({ ...issue, docId });
  }

  const doc: StDoc = {
    docId,
    filename: node.filename,
    type: detected.type,
    size,
    sha256: hash,
    sections: result.sections,
    notes: [...(detected.note ? [`detection: ${detected.note}`] : []), ...result.notes],
    raw: node.data,
  };

  const entry: StBundle["manifest"][number] = {
    docId,
    filename: node.filename,
    type: detected.type,
    size,
    sha256: hash,
    status:
      status === "locked"
        ? "locked"
        : hasErrors && result.sections.length === 0
          ? "error"
          : "extracted",
    ...(status === "locked" ? { detail: Errors.pdfLocked } : {}),
    ...(errorIssues.length > 0 && result.sections.length === 0
      ? { detail: errorIssues[0]?.code }
      : {}),
    ...(result.children.length > 0 ? { children: [] } : {}),
  };
  ctx.docCount++;
  ctx.docs.push(doc);
  ctx.manifest.push(entry);
  ctx.hashToDocId.set(hash, docId);

  if (status === "locked") return docId;

  const childHashes = new Set(ancestorHashes).add(hash);
  for (const [childIndex, child] of result.children.entries()) {
    const childDocId = await walk(ctx, child, docId, childIndex + 1, depth + 1, childHashes);
    if (childDocId !== null && entry.children) entry.children.push(childDocId);
  }
  return docId;
}

/**
 * Deterministically ingest one or more source files into a bundle of
 * structured-text documents with a manifest and a run report. Identical input
 * + options ⇒ identical bundle (byte-for-byte, no timestamps inside).
 */
export async function ingestFiles(
  sources: SourceFile[],
  options: IngestOptions = {},
): Promise<StBundle> {
  const ctx: WalkContext = {
    options: { ...DEFAULT_INGEST_OPTIONS, ...options },
    docs: [],
    manifest: [],
    warnings: [],
    errors: [],
    rootCounter: 0,
    docCount: 0,
    hashToDocId: new Map(),
  };

  for (const source of sources) {
    await walk(ctx, source, null, 0, 0, new Set());
  }

  const extractedCount = ctx.manifest.filter((e) => e.status === "extracted").length;
  const status =
    extractedCount === 0 && ctx.manifest.length > 0
      ? "failed"
      : ctx.errors.length > 0
        ? "partial_ok"
        : "ok";

  return {
    docs: ctx.docs,
    manifest: ctx.manifest,
    report: { status, docCount: ctx.docCount, warnings: ctx.warnings, errors: ctx.errors },
  };
}

export const ingestSource = (source: SourceFile, options?: IngestOptions): Promise<StBundle> =>
  ingestFiles([source], options);
