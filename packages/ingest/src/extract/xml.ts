import { XMLParser, XMLValidator } from "fast-xml-parser";
import { decodeText, type ExtractResult, normalizeText, truncateText } from "../common.ts";
import { Errors, type IngestOptions } from "../types.ts";

const MAX_ELEMENT_COUNT = 1000;
const MAX_SAMPLE_PATHS = 30;
const MAX_SAMPLE_VALUE_CHARS = 80;
const MAX_DEPTH = 6;

interface WalkState {
  count: number;
  samples: string[];
}

function walk(node: unknown, path: string, depth: number, state: WalkState): void {
  if (state.count >= MAX_ELEMENT_COUNT || depth > MAX_DEPTH) return;
  if (Array.isArray(node)) {
    for (const item of node.slice(0, 3)) walk(item, path, depth + 1, state);
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key.startsWith("@_") || key === "#text") continue;
      state.count++;
      if (state.count > MAX_ELEMENT_COUNT) return;
      const childPath = path.length > 0 ? `${path}.${key}` : key;
      if (
        value !== null &&
        typeof value === "object" &&
        (Array.isArray(value) || Object.keys(value as Record<string, unknown>).length > 0)
      ) {
        walk(value, childPath, depth + 1, state);
      } else if (state.samples.length < MAX_SAMPLE_PATHS) {
        const text = String(value ?? "").slice(0, MAX_SAMPLE_VALUE_CHARS);
        state.samples.push(`${childPath} = ${text}`);
      } else {
        state.count = MAX_ELEMENT_COUNT + 1;
        return;
      }
    }
  }
}

/** XML: structural summary (root, element count, sample leaf paths) + raw text. */
export function extractXml(data: Buffer, options: Required<IngestOptions>): ExtractResult {
  const { text: raw, issues } = decodeText(data);
  const text = normalizeText(raw);
  const notes: string[] = [];

  // fast-xml-parser is lenient by default; validate first so broken XML is a
  // typed parse failure instead of a silently partial structure.
  const validation = XMLValidator.validate(text, { allowBooleanAttributes: true });
  if (validation !== true) {
    return {
      sections: [],
      notes: [],
      children: [],
      issues: [
        ...issues,
        {
          code: Errors.parseFailed,
          message: `XML validation failed: ${typeof validation === "object" ? validation.err?.msg : "unknown"}`,
        },
      ],
    };
  }

  let rootKey = "";
  let rootChildren: string[] = [];
  let elementCount = 0;
  const state: WalkState = { count: 0, samples: [] };
  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: "@_",
      isArray: () => false,
    });
    const doc = parser.parse(text) as Record<string, unknown>;
    const roots = Object.keys(doc).filter((k) => !k.startsWith("?"));
    rootKey = roots[0] ?? "";
    const root = rootKey !== "" ? doc[rootKey] : undefined;
    if (root !== null && typeof root === "object") {
      rootChildren = Object.keys(root as Record<string, unknown>).filter(
        (k) => !k.startsWith("@_") && k !== "#text",
      );
    }
    walk(doc, "", 0, state);
    elementCount = state.count;
    if (state.count > MAX_ELEMENT_COUNT) notes.push(`element count capped at ${MAX_ELEMENT_COUNT}`);
  } catch (error) {
    return {
      sections: [],
      notes: [],
      children: [],
      issues: [
        ...issues,
        {
          code: Errors.parseFailed,
          message: `XML parse failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }

  const sections: ExtractResult["sections"] = [
    {
      name: "structure",
      content: [
        `root: ${rootKey}`,
        `root children: ${rootChildren.join(", ")}`,
        `elements (approx): ${elementCount}`,
        ...state.samples,
      ].join("\n"),
    },
  ];
  const { text: bodyText, note } = truncateText(text, options.maxTextChars);
  sections.push({ name: "raw", content: bodyText });
  if (note) notes.push(note);

  return { sections, notes, children: [], issues };
}
