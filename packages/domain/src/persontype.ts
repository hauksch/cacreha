import { Persontype, type Persontype as PersontypeValue } from "./iff.ts";

export interface ClassifyPersontypeInput {
  /** Raw display name as found in the document (may contain legal-form suffixes). */
  name?: string | null;
  /** Legal form if stated separately („Rechtsform“). */
  legalform?: string | null;
  /** Salutation evidence, if any („Herr“/„Frau“). */
  salutation?: "male" | "female" | null;
}

function normalize(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[&+]/g, " und ")
      .replace(/[.()[\],;]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      // collapsed „e.V.“ re-joins into a single marker token
      .replace(/\be v\b/g, "ev")
  );
}

const LEGAL_FORM_TOKENS = new Set([
  "gmbh",
  "ug",
  "ag",
  "eg",
  "gbr",
  "ohg",
  "kg",
  "se",
  "stiftung",
  "ev",
  "kv",
]);

/**
 * Deterministic persontype classification per the IFF contract:
 * 0 unknown, 1 man, 2 woman, 3 „Einzelunternehmer“, 4 everything ending with
 * „GmbH & Co. KG“, 5 everything else (other legal forms).
 */
export function classifyPersontype(input: ClassifyPersontypeInput): PersontypeValue {
  const combined = normalize(`${input.name ?? ""} ${input.legalform ?? ""}`).trim();

  if (/gmbh und co\.? kg$/.test(combined)) return Persontype.GmbhCoKg;

  if (/(\be\.?\s*k\.?$|einzelunternehmer\b)/.test(combined)) return Persontype.Einzelunternehmer;

  const tokens = combined.split(" ");
  if (tokens.some((token) => LEGAL_FORM_TOKENS.has(token))) return Persontype.OtherLegalForm;

  if (input.salutation === "male") return Persontype.Man;
  if (input.salutation === "female") return Persontype.Woman;

  return Persontype.Unknown;
}
