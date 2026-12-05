import type { Address, Debtor, Iff } from "./iff.ts";
import type { RuleCheckResult, RuleContext, RuleViolation } from "./rules.ts";

/**
 * Serializer contract. The IFF is converted into the Fachanwendung import
 * format by a `SerializerAdapter`; the placeholder XML adapter in
 * `xml-serializer.ts` implements the documented shape (see
 * `docs/contracts/export-xml.md`) and gets replaced by the real format once
 * samples are available.
 */

export interface ExportFile {
  /** File name inside the export ZIP, relative to the item folder. */
  name: string;
  content: string;
}

export interface SerializeResult {
  files: ExportFile[];
}

export interface SerializerAdapter {
  id: string;
  /** Format version implemented by this adapter. */
  version: string;
  /** Rule check plus adapter-specific conversion checks. */
  check(iff: Iff, ctx?: RuleContext): RuleCheckResult;
  /** Serialize; callers must run `check` first and surface any findings. */
  serialize(iff: Iff): SerializeResult;
}

export type { Address, Debtor, Iff, RuleCheckResult, RuleContext, RuleViolation };
