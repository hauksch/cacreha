import type { StBundle, StDoc } from "./types.ts";

const AZ_CANDIDATE_RE = /(?:^|[^\d])(\d{8,15})(?:[^\d]|$)/g;
const HEADER_PREVIEW_CHARS = 240;
const SECTION_SUMMARY_LIMIT = 4;
const MAX_AZ_CANDIDATES = 10;

/** Cheap case-reference-number („Aktenzeichen“) candidates from doc text. */
export function azCandidates(bundle: StBundle): string[] {
  const found = new Set<string>();
  for (const doc of bundle.docs) {
    for (const section of doc.sections) {
      if (section.content.length === 0) continue;
      const text = section.content.slice(0, 2000);
      for (const match of text.matchAll(AZ_CANDIDATE_RE)) {
        if (match[1]) found.add(match[1]);
        if (found.size >= MAX_AZ_CANDIDATES) return [...found];
      }
    }
  }
  return [...found];
}

function describeDoc(doc: StDoc): string {
  const pages = doc.sections.filter((s) => /^page-\d+$/.test(s.name)).length;
  const sheets = doc.sections.filter((s) => /^sheet-\d+$/.test(s.name)).length;
  const parts: string[] = [];
  if (pages > 0) parts.push(`${pages} page(s)`);
  if (sheets > 0) parts.push(`${sheets} sheet(s)`);
  if (doc.notes.length > 0)
    parts.push(`notes: ${doc.notes.slice(0, SECTION_SUMMARY_LIMIT).join("; ")}`);
  return parts.length > 0 ? `, ${parts.join(", ")}` : "";
}

function headerPreview(doc: StDoc): string | null {
  const headers = doc.sections.find((s) => s.name === "headers");
  if (!headers) return null;
  const flat = headers.content.replace(/\n/g, " · ");
  return flat.length > HEADER_PREVIEW_CHARS ? `${flat.slice(0, HEADER_PREVIEW_CHARS)}…` : flat;
}

/**
 * The metadata set that gets appended to the agent system prompt. Compact by
 * design — details come via tools, not via the prompt (token discipline).
 */
export function buildMetadataSet(bundle: StBundle): string {
  const lines: string[] = [];
  lines.push(`## Documents (${bundle.docs.length} extracted, run status: ${bundle.report.status})`);
  lines.push(`| docId | file | type | size | status |`);
  for (const entry of bundle.manifest) {
    const status = entry.detail ? `${entry.status} (${entry.detail})` : entry.status;
    lines.push(
      `| ${entry.docId} | ${entry.filename} | ${entry.type} | ${entry.size} | ${status} |`,
    );
  }
  for (const doc of bundle.docs) {
    const header = headerPreview(doc);
    lines.push(`### ${doc.docId} (${doc.filename}, ${doc.type}${describeDoc(doc)})`);
    if (header) lines.push(`headers: ${header}`);
  }
  const candidates = azCandidates(bundle);
  if (candidates.length > 0)
    lines.push(
      `case-reference candidates (verify in documents, never trust blindly): ${candidates.join(", ")}`,
    );
  if (bundle.report.errors.length > 0) {
    lines.push(
      `ingest errors: ${bundle.report.errors.map((e) => `${e.code} (${e.docId ?? "n/a"})`).join(", ")}`,
    );
  }
  return lines.join("\n");
}
