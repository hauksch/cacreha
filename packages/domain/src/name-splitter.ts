import type { DebtorName } from "./iff.ts";

/**
 * Name field packing. The four name fields (`first_name`, `name1`, `name2`,
 * `name3`) mirror the letterhead and are therefore the real bottleneck:
 * each field may hold at most 40 characters (configurable via rule context).
 * Packing breaks only at sensible boundaries (surnames, spaces, hyphens);
 * it never truncates mid-word — an input that cannot fit yields `null` and
 * the caller surfaces a rule violation instead.
 */

export const MAX_NAME_FIELD_LENGTH = 40;

/** The three surname-side fields; `first_name` is handled separately. */
const SURNAME_FIELD_COUNT = 3;

/**
 * Greedily pack `segments` (joined by `joiner`) into at most
 * `SURNAME_FIELD_COUNT` fields, each at most `maxLength` characters.
 * `prefix` is glued to the start of the first field only (e.g. "SG").
 * Returns `null` when the input cannot fit without truncation.
 */
export function packSegments(
  prefix: string,
  joiner: string,
  segments: string[],
  maxLength: number = MAX_NAME_FIELD_LENGTH,
): string[] | null {
  const fields: string[] = [];
  let current: string | null = null;

  for (const segment of segments) {
    if (segment.length > maxLength) return null;
    const merged: string = current === null ? prefix + segment : current + joiner + segment;
    if (merged.length <= maxLength) {
      current = merged;
      continue;
    }
    if (current !== null) {
      fields.push(current);
      if (fields.length === SURNAME_FIELD_COUNT) return null;
      current = segment;
      continue;
    }
    // First segment alone overflows together with the prefix (e.g. "SG" + a
    // 39-char surname). There is no sensible break — fail loudly.
    return null;
  }

  if (current !== null) fields.push(current);
  return fields.length > 0 ? fields : null;
}

function fieldsToDebtorName(firstName: string, fields: string[]): DebtorName {
  const [name1 = "", name2 = "", name3 = ""] = fields;
  return { first_name: firstName, name1, name2, name3 };
}

/**
 * Build the composite „Schuldnermeinschaft“ debtor name:
 * `"SG " + surname1 + " + " + surname2 + …` (spaces around the separator),
 * packed across name1/name2/name3 at surname boundaries. Returns `null`
 * when the surnames cannot fit within the letterhead fields.
 */
export function deriveSgDebtorName(
  surnames: string[],
  maxLength: number = MAX_NAME_FIELD_LENGTH,
): DebtorName | null {
  const cleaned = surnames.map((s) => s.trim()).filter((s) => s.length > 0);
  if (cleaned.length === 0) return null;
  const fields = packSegments("SG ", " + ", cleaned, maxLength);
  return fields === null ? null : fieldsToDebtorName("", fields);
}

/**
 * Heuristic splitter for a full display name: leading tokens become
 * `first_name`, the last token becomes the surname. A surname longer than
 * the limit is broken at hyphen boundaries and packed into name1/name2/name3.
 * Returns `null` when nothing sensible fits.
 */
export function splitFullName(
  fullName: string,
  maxLength: number = MAX_NAME_FIELD_LENGTH,
): DebtorName | null {
  const tokens = fullName
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;

  if (tokens.length === 1) {
    const fields = packSegments("", "", [tokens[0] ?? ""], maxLength);
    return fields === null ? null : fieldsToDebtorName("", fields);
  }

  const firstName = tokens.slice(0, -1).join(" ");
  if (firstName.length > maxLength) return null;

  // Break the surname at hyphen boundaries (keeping the hyphen attached).
  const surname = tokens[tokens.length - 1] ?? "";
  const segments = surname.split(/(?<=-)/);
  const fields = packSegments("", "", segments, maxLength);
  return fields === null ? null : fieldsToDebtorName(firstName, fields);
}
