/**
 * Ingest data model. Every content unit of a work item — the source file
 * itself and every nested attachment — becomes one `StDoc` with typed
 * sections, plus a manifest entry and a run report. Deterministic:
 * identical input + options ⇒ identical bundle (no timestamps inside;
 * stamping is the server's concern).
 */

export type DocType =
  | "eml"
  | "msg"
  | "pdf"
  | "xlsx"
  | "csv"
  | "xml"
  | "json"
  | "txt"
  | "image"
  | "zip"
  | "unknown";

export type PartStatus = "extracted" | "unsupported" | "locked" | "error";

export interface IngestIssue {
  code: string;
  message: string;
  docId?: string;
  part?: string;
}

export interface ManifestEntry {
  docId: string;
  filename: string;
  type: DocType;
  size: number;
  sha256: string;
  status: PartStatus;
  /** Reason code for non-extracted parts, e.g. `E-UNSUPPORTED-TYPE`. */
  detail?: string;
  /** doc-ids of extracted children (container parts). */
  children?: string[];
}

export interface StSection {
  name: string;
  content: string;
}

export interface StDoc {
  docId: string;
  filename: string;
  type: DocType;
  size: number;
  sha256: string;
  /** Typed sections — the machine-readable source of truth. */
  sections: StSection[];
  /** Non-fatal notes, e.g. `needs_ocr:pages=2,3`, truncation markers. */
  notes: string[];
  /** Raw bytes of the underlying file (source or extracted attachment). */
  raw: Buffer;
}

export interface IngestReport {
  status: "ok" | "partial_ok" | "failed";
  docCount: number;
  warnings: IngestIssue[];
  errors: IngestIssue[];
}

export interface StBundle {
  docs: StDoc[];
  manifest: ManifestEntry[];
  report: IngestReport;
}

export interface IngestOptions {
  maxDepth?: number;
  maxDocs?: number;
  maxFileBytes?: number;
  maxTextChars?: number;
}

export const DEFAULT_INGEST_OPTIONS: Required<IngestOptions> = {
  maxDepth: 5,
  maxDocs: 50,
  maxFileBytes: 100 * 1024 * 1024,
  maxTextChars: 200_000,
};

/** Stable error codes, documented in the README. */
export const Errors = {
  unsupportedType: "E-UNSUPPORTED-TYPE",
  pdfLocked: "E-PDF-LOCKED",
  charsetUndecodable: "E-CHARSET-UNDECODABLE",
  sizeLimit: "E-SIZE-LIMIT",
  depthLimit: "E-DEPTH-LIMIT",
  docLimit: "E-DOC-LIMIT",
  cycle: "E-CYCLE",
  parseFailed: "E-PARSE-FAILED",
} as const;
