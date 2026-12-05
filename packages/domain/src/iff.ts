/**
 * IFF — Intermediate Import Format. This module is the single source of truth:
 * the published JSON Schema contract (`docs/contracts/iff.schema.json`) is
 * generated from it via `z.toJSONSchema` (see scripts/generate-contracts.ts).
 */
import { z } from "zod";

export const IFF_VERSION = "1.0";

export const Persontype = {
  Unknown: 0,
  Man: 1,
  Woman: 2,
  Einzelunternehmer: 3,
  GmbhCoKg: 4,
  OtherLegalForm: 5,
} as const;
export type Persontype = (typeof Persontype)[keyof typeof Persontype];

const persontypeSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
  z.literal(5),
]);

/** Amounts are euros with at most two decimal places. */
export function isMoneyAmount(v: number): boolean {
  if (!Number.isFinite(v)) return false;
  const cents = Math.round(v * 100);
  return Math.abs(v * 100 - cents) < 1e-6;
}

const moneySchema = z.number().refine(isMoneyAmount, {
  message: "amount must be a finite number with at most two decimal places",
});

/** Calendar date, `YYYY-MM-DD`. Semantic sanity is a rule-machine concern, not a schema concern. */
export const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * Event codes identify an event against the event-code tables (see event-codes.ts):
 * a letter prefix H (principal claim), K (cost) or Z (payment/credit) plus 1–4
 * digits, at most 5 characters in total — e.g. `H05` („05 - Dienstleistungsvertrag“).
 */
export const eventCodeSchema = z.string().regex(/^[HKZ]\d{1,4}$/);

export const debtorNameSchema = z.object({
  first_name: z.string(),
  name1: z.string(),
  name2: z.string(),
  name3: z.string(),
});
export type DebtorName = z.infer<typeof debtorNameSchema>;

export const addressSchema = z.object({
  street: z.string(),
  zip: z.string(),
  city: z.string(),
  country: z.string(),
});
export type Address = z.infer<typeof addressSchema>;

export const debtorSchema = z.object({
  name: debtorNameSchema,
  persontype: persontypeSchema,
  legalform: z.string(),
  address: addressSchema,
});
export type Debtor = z.infer<typeof debtorSchema>;

/**
 * Interest definition. Absent interest on a principal claim means „Konditionen
 * des Mandanten“ — identical to an explicit `client_setting`.
 */
export const interestSchema = z.discriminatedUnion("definition", [
  z.object({ definition: z.literal("client_setting") }),
  z.object({
    definition: z.literal("fixed"),
    rate_pct: moneySchema,
    start_date: isoDateSchema,
    actual_amount: moneySchema,
  }),
  z.object({
    definition: z.literal("variable"),
    factor_pct: moneySchema,
    start_date: isoDateSchema,
    actual_amount: moneySchema,
  }),
]);
export type Interest = z.infer<typeof interestSchema>;

export const eventSchema = z.object({
  code: eventCodeSchema,
  amount: moneySchema,
  date: isoDateSchema,
  voucher_no: z.string().optional(),
  interest: interestSchema.optional(),
});
export type Event = z.infer<typeof eventSchema>;

export const caseSchema = z.object({
  clientno: z.string().min(1),
  /** Set ⇒ existing case in the Fachanwendung; no debtor objects are required or allowed. */
  existing_case_number: z.string().min(1).nullable(),
  /**
   * The real debtors of the case. For a „Schuldnermeinschaft“ (two or more
   * debtors) the composite SG main debtor is derived deterministically at
   * export conversion — the IFF never carries it.
   */
  debtors: z.array(debtorSchema),
  events: z.array(eventSchema).min(1),
});
export type Case = z.infer<typeof caseSchema>;

export const iffSchema = z.object({
  iff_version: z.literal(IFF_VERSION),
  work_item_id: z.string().min(1),
  cases: z.array(caseSchema).min(1),
});
export type Iff = z.infer<typeof iffSchema>;

export type SchemaIssue = {
  path: string;
  message: string;
};

/** Parse with a flat issue list; use in the rule machine and the submit_iff tool. */
export function parseIff(
  input: unknown,
): { ok: true; iff: Iff } | { ok: false; issues: SchemaIssue[] } {
  const result = iffSchema.safeParse(input);
  if (result.success) return { ok: true, iff: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.map(String).join("."),
      message: issue.message,
    })),
  };
}
