import { defaultEventCodeTable, type EventCategory, type EventCodeTable } from "./event-codes.ts";
import type { Case, Debtor, Event, Interest } from "./iff.ts";
import { type Iff, parseIff } from "./iff.ts";

/**
 * Rule machine: layered validation of an IFF document. Layer 1 is JSON Schema
 * (via zod), layer 2 the domain rules. Rules come in two severities —
 * `error` blocks export, `warning` is surfaced in review but does not block.
 */

export interface RuleViolation {
  rule_id: string;
  /** Index of the offending case, or -1 for document-level findings. */
  case_index: number;
  /** Dot path into the IFF, e.g. `cases[0].debtor.name.name1`. */
  path: string;
  severity: "error" | "warning";
  message: string;
}

export interface RuleCheckResult {
  /** True when no `error`-severity findings remain (warnings do not block). */
  ok: boolean;
  violations: RuleViolation[];
  warnings: RuleViolation[];
}

export interface RuleContext {
  eventCodes: EventCodeTable;
  nameMaxLength: number;
  minYear: number;
  maxFutureYears: number;
  standardFactors: { natural: number; legal: number };
}

export function defaultRuleContext(eventCodes = defaultEventCodeTable): RuleContext {
  return {
    eventCodes,
    nameMaxLength: 40,
    minYear: 1900,
    maxFutureYears: 1,
    standardFactors: { natural: 5, legal: 9 },
  };
}

export function checkIff(input: unknown, ctx: RuleContext = defaultRuleContext()): RuleCheckResult {
  const violations: RuleViolation[] = [];
  const warnings: RuleViolation[] = [];

  const add: Add = (severity, rule_id, caseIndex, path, message) => {
    const finding: RuleViolation = { rule_id, case_index: caseIndex, path, severity, message };
    if (severity === "error") violations.push(finding);
    else warnings.push(finding);
  };

  const parsed = parseIff(input);
  if (!parsed.ok) {
    for (const issue of parsed.issues) {
      add(
        "error",
        "R-SCHEMA",
        caseIndexFromPath(issue.path),
        issue.path || "(document)",
        issue.message,
      );
    }
    return { ok: false, violations, warnings };
  }

  const iff: Iff = parsed.iff;
  iff.cases.forEach((c, caseIndex) => {
    const casePath = `cases[${caseIndex}]`;
    const isExistingCase = c.existing_case_number !== null;

    if (isExistingCase && (c.debtor !== null || c.subdebtors.length > 0)) {
      add(
        "error",
        "R-EXISTING-CASE-DEBTOR",
        caseIndex,
        `${casePath}.debtor`,
        "existing case must be referenced by case number only — no debtor objects allowed",
      );
    }
    if (!isExistingCase && c.debtor === null) {
      add(
        "error",
        "R-DEBTOR-REQUIRED",
        caseIndex,
        `${casePath}.debtor`,
        "new case requires a debtor",
      );
    }

    checkEvents(c, caseIndex, casePath, ctx, add);

    if (!isExistingCase) {
      const hasPrincipal = c.events.some(
        (ev) => ctx.eventCodes.category(ev.code) === "principal" && ev.amount > 0,
      );
      if (!hasPrincipal) {
        add(
          "error",
          "R-PRINCIPAL-POSITIVE",
          caseIndex,
          `${casePath}.events`,
          "new case requires a positive principal claim (H event)",
        );
      }
    }

    if (!isExistingCase) {
      if (c.debtor !== null) {
        checkDebtor(c, caseIndex, casePath, "debtor", c.debtor, ctx, add, "error");
        if (c.debtor.persontype === 0 && c.subdebtors.length === 0) {
          add(
            "error",
            "R-PERSONTYPE-ZERO",
            caseIndex,
            `${casePath}.debtor.persontype`,
            "persontype must not be 0 (unknown)",
          );
        }
        if (c.subdebtors.length > 0 && !c.debtor.name.name1.startsWith("SG")) {
          add(
            "warning",
            "R-SG-PREFIX-EXPECTED",
            caseIndex,
            `${casePath}.debtor.name.name1`,
            "Schuldnermeinschaft: composite debtor name1 is expected to start with „SG“",
          );
        }
      }
      c.subdebtors.forEach((sub, subIndex) => {
        checkDebtor(c, caseIndex, casePath, `subdebtors[${subIndex}]`, sub, ctx, add, "warning");
        if (sub.persontype === 0) {
          add(
            "error",
            "R-PERSONTYPE-ZERO",
            caseIndex,
            `${casePath}.subdebtors[${subIndex}].persontype`,
            "persontype must not be 0 (unknown)",
          );
        }
      });
    }

    // For an existing case the standing claims live in the Fachanwendung, so the
    // balance rule only applies when a principal claim is present in the IFF.
    const hasKnownClaims = c.events.some((ev) => ctx.eventCodes.category(ev.code) === "principal");
    if (!isExistingCase || hasKnownClaims) {
      checkBalance(c.events, caseIndex, casePath, ctx, add);
    }
  });

  return { ok: violations.length === 0, violations, warnings };
}

type Add = (
  severity: "error" | "warning",
  rule_id: string,
  caseIndex: number,
  path: string,
  message: string,
) => void;

function checkEvents(
  c: Case,
  caseIndex: number,
  casePath: string,
  ctx: RuleContext,
  add: Add,
): void {
  c.events.forEach((ev: Event, evIndex: number) => {
    const evPath = `${casePath}.events[${evIndex}]`;
    const entry = ctx.eventCodes.lookup(ev.code);

    if (!entry) {
      add(
        "error",
        "R-CODE-UNKNOWN",
        caseIndex,
        `${evPath}.code`,
        `event code „${ev.code}“ is not in the event-code table`,
      );
      return;
    }

    if (entry.sign === "positive" && ev.amount <= 0) {
      add(
        "error",
        "R-AMOUNT-SIGN",
        caseIndex,
        `${evPath}.amount`,
        `„${entry.label}“ requires a positive amount`,
      );
    }
    if (entry.sign === "negative" && ev.amount >= 0) {
      add(
        "error",
        "R-AMOUNT-SIGN",
        caseIndex,
        `${evPath}.amount`,
        `„${entry.label}“ (credit) requires a negative amount`,
      );
    }
    checkDate(ev.date, caseIndex, `${evPath}.date`, ctx, add);
    if (ev.interest) {
      checkInterest(ev.interest, c, caseIndex, `${evPath}.interest`, entry.category, ctx, add);
    }
    if (entry.category === "principal" && ev.voucher_no === undefined) {
      add(
        "warning",
        "R-VOUCHER-MISSING",
        caseIndex,
        `${evPath}.voucher_no`,
        "principal claim without voucher number (usually present)",
      );
    }
    if (entry.category !== "principal" && ev.interest !== undefined) {
      add(
        "warning",
        "R-INTEREST-UNEXPECTED",
        caseIndex,
        `${evPath}.interest`,
        "interest definition on a non-principal event is unusual",
      );
    }
  });
}

function checkInterest(
  interest: Interest,
  c: Case,
  caseIndex: number,
  path: string,
  category: EventCategory,
  ctx: RuleContext,
  add: Add,
): void {
  if (category !== "principal") {
    add(
      "warning",
      "R-INTEREST-UNEXPECTED",
      caseIndex,
      path,
      "interest definition on a non-principal event is unusual",
    );
    return;
  }

  if (interest.definition === "client_setting") return; // the client's configured „Konditionen“

  const rate = interest.definition === "fixed" ? interest.rate_pct : interest.factor_pct;
  if (rate < 0 || rate > 50) {
    add(
      "warning",
      "R-INTEREST-OUT-OF-RANGE",
      caseIndex,
      path,
      `interest rate/factor ${rate} outside plausible range 0–50`,
    );
  }
  if (interest.definition === "variable") {
    const expected = expectedFactor(c, ctx);
    if (expected !== null && Math.abs(interest.factor_pct - expected) > 1e-9) {
      add(
        "warning",
        "R-INTEREST-FACTOR-UNUSUAL",
        caseIndex,
        path,
        `variable factor ${interest.factor_pct} % deviates from the usual ${expected} % for this persontype`,
      );
    }
  }
  checkDate(interest.start_date, caseIndex, `${path}.start_date`, ctx, add);
}

function expectedFactor(c: Case, ctx: RuleContext): number | null {
  const pt = c.debtor?.persontype ?? 0;
  if (pt === 1 || pt === 2 || pt === 3) return ctx.standardFactors.natural;
  if (pt === 4 || pt === 5) return ctx.standardFactors.legal;
  return null; // persontype 0: no assumption
}

function checkDate(
  date: string,
  caseIndex: number,
  path: string,
  ctx: RuleContext,
  add: Add,
): void {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) {
    add("error", "R-DATE-INVALID", caseIndex, path, `invalid date „${date}“ (expected YYYY-MM-DD)`);
    return;
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const asUtc = new Date(Date.UTC(year, month - 1, day));
  const valid =
    asUtc.getUTCFullYear() === year &&
    asUtc.getUTCMonth() === month - 1 &&
    asUtc.getUTCDate() === day;
  if (!valid) {
    add("error", "R-DATE-INVALID", caseIndex, path, `„${date}“ is not a real calendar date`);
    return;
  }
  if (year < ctx.minYear) {
    add(
      "warning",
      "R-DATE-ANCIENT",
      caseIndex,
      path,
      `date „${date}“ before ${ctx.minYear} is unusual`,
    );
  }
  const now = new Date();
  const futureLimit = new Date(
    Date.UTC(now.getUTCFullYear() + ctx.maxFutureYears, now.getUTCMonth(), now.getUTCDate()),
  );
  if (asUtc.getTime() > futureLimit.getTime()) {
    add(
      "warning",
      "R-DATE-FUTURE",
      caseIndex,
      path,
      `date „${date}“ lies more than ${ctx.maxFutureYears} year(s) in the future`,
    );
  }
}

function checkDebtor(
  c: Case,
  caseIndex: number,
  casePath: string,
  fieldPath: string,
  debtor: Debtor,
  ctx: RuleContext,
  add: Add,
  addressSeverity: "error" | "warning",
): void {
  const path = `${casePath}.${fieldPath}`;
  const nameFields: Array<[string, string]> = [
    ["first_name", debtor.name.first_name],
    ["name1", debtor.name.name1],
    ["name2", debtor.name.name2],
    ["name3", debtor.name.name3],
  ];
  for (const [field, value] of nameFields) {
    if (value.length > ctx.nameMaxLength) {
      add(
        "error",
        "R-NAME-LENGTH",
        caseIndex,
        `${path}.name.${field}`,
        `„${field}“ exceeds ${ctx.nameMaxLength} characters (letterhead limit)`,
      );
    }
  }
  if (debtor.name.name1.trim().length === 0) {
    add("error", "R-NAME-REQUIRED", caseIndex, `${path}.name.name1`, "name1 must not be empty");
  }

  const missingAddress = ["street", "zip", "city"].filter((f) => {
    const value = debtor.address[f as "street" | "zip" | "city"];
    return value.trim().length === 0;
  });
  if (missingAddress.length > 0) {
    add(
      addressSeverity,
      "R-ADDRESS-INCOMPLETE",
      caseIndex,
      `${path}.address`,
      `address incomplete: missing ${missingAddress.join(", ")}`,
    );
  } else if (debtor.address.country.trim().length === 0) {
    add(
      "warning",
      "R-ADDRESS-INCOMPLETE",
      caseIndex,
      `${path}.address.country`,
      "country not specified",
    );
  }
}

function checkBalance(
  events: Event[],
  caseIndex: number,
  casePath: string,
  ctx: RuleContext,
  add: Add,
): void {
  // Payments must never exceed claims at any point in date order. Credits
  // (negative Z amounts) reduce the claim side, like a negative principal.
  const allDatesValid = events.every((ev) => !Number.isNaN(Date.parse(`${ev.date}T00:00:00Z`)));
  const ordered = events
    .map((ev, index) => ({ ev, index }))
    .sort((a, b) => {
      if (allDatesValid) {
        const byDate = a.ev.date.localeCompare(b.ev.date);
        if (byDate !== 0) return byDate;
      }
      return a.index - b.index;
    });

  let claims = 0;
  let payments = 0;
  for (const { ev } of ordered) {
    const category = ctx.eventCodes.category(ev.code);
    if (category === "principal" || category === "cost") {
      claims += ev.amount;
    } else if (category === "payment_credit") {
      if (ev.amount >= 0) payments += ev.amount;
      else claims += ev.amount;
    }
    if (payments > claims + 1e-9) {
      add(
        "error",
        "R-BALANCE-EXCEEDED",
        caseIndex,
        `${casePath}.events`,
        `payments (${payments.toFixed(2)}) exceed claims (${claims.toFixed(2)}) at event „${ev.code}“ dated ${ev.date}`,
      );
      return;
    }
  }
}

function caseIndexFromPath(path: string): number {
  const m = /cases\.(\d+)|cases\[(\d+)\]/.exec(path);
  if (!m) return -1;
  return Number(m[1] ?? m[2]);
}
