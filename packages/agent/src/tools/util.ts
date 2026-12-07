import type { StBundle, StDoc } from "@cch/ingest";

/** Shared helpers for the agent tool factories. */

export function docById(bundle: StBundle, docId: string): StDoc | undefined {
  return bundle.docs.find((d) => d.docId === docId);
}

/** Uniform text tool result with the byte length in `details`. */
export function textResult(result: string) {
  return {
    content: [{ type: "text" as const, text: result }],
    details: { length: result.length },
  };
}
