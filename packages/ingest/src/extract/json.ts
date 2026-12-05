import { decodeText, type ExtractResult, truncateText } from "../common.ts";
import { Errors, type IngestOptions } from "../types.ts";

const MAX_SAMPLE_PATHS = 40;
const MAX_SAMPLE_VALUE_CHARS = 80;
const MAX_DEPTH = 6;

interface WalkState {
  samples: string[];
}

function walk(node: unknown, path: string, depth: number, state: WalkState): void {
  if (state.samples.length >= MAX_SAMPLE_PATHS || depth > MAX_DEPTH) return;
  if (Array.isArray(node)) {
    if (node.length > 0) walk(node[0], `${path}[0]`, depth + 1, state);
    return;
  }
  if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (state.samples.length >= MAX_SAMPLE_PATHS) return;
      const childPath = path.length > 0 ? `${path}.${key}` : key;
      if (value !== null && typeof value === "object") {
        if (Array.isArray(value)) {
          state.samples.push(`${childPath}: array[${value.length}]`);
          walk(value, childPath, depth + 1, state);
        } else {
          walk(value, childPath, depth + 1, state);
        }
      } else {
        state.samples.push(
          `${childPath}: ${typeof value} = ${String(value).slice(0, MAX_SAMPLE_VALUE_CHARS)}`,
        );
      }
    }
  }
}

/** JSON: shape summary (typed leaf samples) + raw text. */
export function extractJson(data: Buffer, options: Required<IngestOptions>): ExtractResult {
  const { text: raw, issues } = decodeText(data);
  const text = raw.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      sections: [],
      notes: [],
      children: [],
      issues: [
        ...issues,
        {
          code: Errors.parseFailed,
          message: `JSON parse failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }

  const state: WalkState = { samples: [] };
  walk(parsed, "", 0, state);

  const sections: ExtractResult["sections"] = [
    {
      name: "structure",
      content: [
        `type: ${Array.isArray(parsed) ? `array[${parsed.length}]` : typeof parsed}`,
        ...state.samples,
      ].join("\n"),
    },
  ];
  const { text: bodyText, note } = truncateText(text, options.maxTextChars);
  sections.push({ name: "raw", content: bodyText });
  const notes: string[] = [];
  if (note) notes.push(note);

  return { sections, notes, children: [], issues };
}
