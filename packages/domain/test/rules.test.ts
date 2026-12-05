import { describe, expect, it } from "vitest";
import { EventCodeTable } from "../src/event-codes.ts";
import type { Case, Iff } from "../src/iff.ts";
import { checkIff, defaultRuleContext, type RuleContext } from "../src/rules.ts";

function debtor(
  first: string,
  name1: string,
  persontype: Case["debtors"][number]["persontype"],
  overrides: Partial<Pick<Case["debtors"][number], "legalform">> & {
    address?: Partial<Case["debtors"][number]["address"]>;
  } = {},
): Case["debtors"][number] {
  return {
    name: { first_name: first, name1, name2: "", name3: "" },
    persontype,
    legalform: overrides.legalform ?? "",
    address: {
      street: "Musterweg 1",
      zip: "12345",
      city: "Musterstadt",
      country: "DE",
      ...overrides.address,
    },
  };
}

function makeCase(overrides: Partial<Case> = {}): Case {
  return {
    clientno: "4711",
    existing_case_number: null,
    debtors: [debtor("Max", "Mustermann", 1)],
    events: [{ code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" }],
    ...overrides,
  };
}

function makeIff(cases: Case[]): Iff {
  return { iff_version: "1.0", work_item_id: "item-1", cases };
}

function errorIds(result: ReturnType<typeof checkIff>): string[] {
  return result.violations.map((v) => v.rule_id);
}

function warningIds(result: ReturnType<typeof checkIff>): string[] {
  return result.warnings.map((v) => v.rule_id);
}

describe("rule machine — happy path", () => {
  it("accepts a valid new case", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" },
            { code: "K01", amount: 19.35, date: "2026-03-02" },
            { code: "Z01", amount: 200, date: "2026-03-10" },
          ],
        }),
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.violations).toHaveLength(0);
    expect(result.warnings).toHaveLength(0);
  });

  it("accepts an existing case referenced by case number with only a payment", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          existing_case_number: "AZ-2026-001",
          debtors: [],
          events: [{ code: "Z01", amount: 500, date: "2026-03-10" }],
        }),
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.violations).toHaveLength(0);
  });

  it("accepts a Schuldnermeinschaft expressed as multiple real debtors", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          debtors: [debtor("Max", "Müller", 1), debtor("Ursula Maria", "Müller-Brandenburger", 2)],
        }),
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.violations).toHaveLength(0);
  });
});

describe("rule machine — structural rules", () => {
  it("R-DEBTOR-REQUIRED: new case without debtors", () => {
    const result = checkIff(makeIff([makeCase({ debtors: [] })]));
    expect(errorIds(result)).toContain("R-DEBTOR-REQUIRED");
    expect(result.ok).toBe(false);
  });

  it("R-EXISTING-CASE-DEBTOR: existing case must not carry debtor objects", () => {
    const result = checkIff(makeIff([makeCase({ existing_case_number: "AZ-2026-001" })]));
    expect(errorIds(result)).toContain("R-EXISTING-CASE-DEBTOR");
  });

  it("R-PRINCIPAL-POSITIVE: new case without positive principal claim", () => {
    const result = checkIff(
      makeIff([makeCase({ events: [{ code: "K01", amount: 20, date: "2026-03-01" }] })]),
    );
    expect(errorIds(result)).toContain("R-PRINCIPAL-POSITIVE");
  });

  it("R-SCHEMA: schema violations surface as errors at the right case index", () => {
    const input = { iff_version: "1.0", work_item_id: "item-1", cases: [{ clientno: "" }] };
    const result = checkIff(input);
    expect(errorIds(result)).toContain("R-SCHEMA");
    const schemaFinding = result.violations.find((v) => v.rule_id === "R-SCHEMA");
    expect(schemaFinding?.case_index).toBe(0);
  });

  it("R-SCHEMA: document-level violations report case index -1", () => {
    const result = checkIff({ iff_version: "2.0", work_item_id: "item-1", cases: [] });
    expect(result.violations.every((v) => v.case_index === -1)).toBe(true);
  });
});

describe("rule machine — event rules", () => {
  it("R-CODE-UNKNOWN: code not in the table", () => {
    const result = checkIff(
      makeIff([makeCase({ events: [{ code: "H99", amount: 10, date: "2026-03-01" }] })]),
    );
    expect(errorIds(result)).toContain("R-CODE-UNKNOWN");
  });

  it("R-AMOUNT-SIGN: credit with positive amount, payment with zero amount", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "H05", amount: 100, date: "2026-03-01", voucher_no: "V1" },
            { code: "Z02", amount: 50, date: "2026-03-02" },
            { code: "Z01", amount: 0, date: "2026-03-03" },
          ],
        }),
      ]),
    );
    const signs = result.violations.filter((v) => v.rule_id === "R-AMOUNT-SIGN");
    expect(signs).toHaveLength(2);
  });

  it("R-BALANCE-EXCEEDED: payments exceed claims", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "H05", amount: 100, date: "2026-01-01", voucher_no: "V1" },
            { code: "Z01", amount: 200, date: "2026-01-02" },
          ],
        }),
      ]),
    );
    expect(errorIds(result)).toContain("R-BALANCE-EXCEEDED");
  });

  it("balance check sorts by date: claim arriving earlier by date legitimizes an earlier-positioned payment", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "Z01", amount: 100, date: "2026-01-05" },
            { code: "H05", amount: 100, date: "2026-01-01", voucher_no: "V1" },
          ],
        }),
      ]),
    );
    expect(errorIds(result)).not.toContain("R-BALANCE-EXCEEDED");
  });

  it("credits reduce the claim side like negative principals", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "H05", amount: 100, date: "2026-01-01", voucher_no: "V1" },
            { code: "Z02", amount: -50, date: "2026-01-02" },
            { code: "Z01", amount: 50, date: "2026-01-03" },
          ],
        }),
      ]),
    );
    expect(errorIds(result)).not.toContain("R-BALANCE-EXCEEDED");
    expect(result.ok).toBe(true);
  });

  it("a payment that only exceeds claims because a credit reduced them is a breach", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "H05", amount: 100, date: "2026-01-01", voucher_no: "V1" },
            { code: "Z02", amount: -100, date: "2026-01-02" },
            { code: "Z01", amount: 50, date: "2026-01-03" },
          ],
        }),
      ]),
    );
    expect(errorIds(result)).toContain("R-BALANCE-EXCEEDED");
  });

  it("balance check is skipped for existing cases without a local principal claim", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          existing_case_number: "AZ-2026-001",
          debtors: [],
          events: [{ code: "Z01", amount: 100000, date: "2026-03-10" }],
        }),
      ]),
    );
    expect(errorIds(result)).not.toContain("R-BALANCE-EXCEEDED");
    expect(result.ok).toBe(true);
  });

  it("R-VOUCHER-MISSING: principal without voucher number is a warning only", () => {
    const result = checkIff(
      makeIff([makeCase({ events: [{ code: "H05", amount: 100, date: "2026-03-01" }] })]),
    );
    expect(warningIds(result)).toContain("R-VOUCHER-MISSING");
    expect(result.ok).toBe(true);
  });
});

describe("rule machine — interest rules", () => {
  function withVariableInterest(factor: number, persontype: 1 | 2 | 3 | 4 | 5) {
    return makeCase({
      debtors: [debtor("Max", "Mustermann", persontype)],
      events: [
        {
          code: "H05",
          amount: 100,
          date: "2026-03-01",
          voucher_no: "V1",
          interest: {
            definition: "variable",
            factor_pct: factor,
            start_date: "2026-03-01",
            actual_amount: 5,
          },
        },
      ],
    });
  }

  it("client_setting interest is always fine", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            {
              code: "H05",
              amount: 100,
              date: "2026-03-01",
              voucher_no: "V1",
              interest: { definition: "client_setting" },
            },
          ],
        }),
      ]),
    );
    expect(result.ok).toBe(true);
    expect(result.warnings).toHaveLength(0);
  });

  it("R-INTEREST-FACTOR-UNUSUAL: 9 % factor for a natural person", () => {
    const result = checkIff(makeIff([withVariableInterest(9, 1)]));
    expect(warningIds(result)).toContain("R-INTEREST-FACTOR-UNUSUAL");
    expect(result.ok).toBe(true);
  });

  it("5 % factor for a natural person raises no warning", () => {
    const result = checkIff(makeIff([withVariableInterest(5, 1)]));
    expect(warningIds(result)).not.toContain("R-INTEREST-FACTOR-UNUSUAL");
  });

  it("9 % factor for a legal person (GmbH & Co. KG) raises no warning", () => {
    const result = checkIff(makeIff([withVariableInterest(9, 4)]));
    expect(warningIds(result)).not.toContain("R-INTEREST-FACTOR-UNUSUAL");
  });

  it("R-INTEREST-OUT-OF-RANGE: implausible factor", () => {
    const result = checkIff(makeIff([withVariableInterest(60, 1)]));
    expect(warningIds(result)).toContain("R-INTEREST-OUT-OF-RANGE");
  });

  it("R-INTEREST-UNEXPECTED: interest definition on a cost event", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          events: [
            { code: "H05", amount: 100, date: "2026-03-01", voucher_no: "V1" },
            {
              code: "K01",
              amount: 20,
              date: "2026-03-02",
              interest: { definition: "client_setting" },
            },
          ],
        }),
      ]),
    );
    expect(warningIds(result)).toContain("R-INTEREST-UNEXPECTED");
  });
});

describe("rule machine — debtor rules", () => {
  it("R-PERSONTYPE-ZERO: unknown persontype is rejected for every debtor", () => {
    const c = makeCase();
    c.debtors[0]!.persontype = 0;
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).toContain("R-PERSONTYPE-ZERO");
  });

  it("persontype 0 is also rejected when further debtors are present (SG derivation happens at export)", () => {
    const c = makeCase({ debtors: [debtor("Max", "Müller", 0), debtor("Anna", "Meyer", 2)] });
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).toContain("R-PERSONTYPE-ZERO");
  });

  it("R-NAME-LENGTH: 41 characters exceed the letterhead limit", () => {
    const c = makeCase();
    c.debtors[0]!.name.name1 = "X".repeat(41);
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).toContain("R-NAME-LENGTH");
  });

  it("40 characters are within the letterhead limit", () => {
    const c = makeCase();
    c.debtors[0]!.name.name1 = "X".repeat(40);
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).not.toContain("R-NAME-LENGTH");
  });

  it("R-NAME-REQUIRED: empty name1", () => {
    const c = makeCase();
    c.debtors[0]!.name.name1 = "";
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).toContain("R-NAME-REQUIRED");
  });

  it("R-ADDRESS-INCOMPLETE: missing city is an error on a debtor", () => {
    const c = makeCase();
    c.debtors[0]!.address.city = "";
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).toContain("R-ADDRESS-INCOMPLETE");
  });

  it("R-ADDRESS-INCOMPLETE: missing country alone is a warning", () => {
    const c = makeCase();
    c.debtors[0]!.address.country = "";
    const result = checkIff(makeIff([c]));
    expect(errorIds(result)).not.toContain("R-ADDRESS-INCOMPLETE");
    expect(warningIds(result)).toContain("R-ADDRESS-INCOMPLETE");
  });

  it("existing cases with debtors report the structural rule instead of debtor checks", () => {
    const result = checkIff(
      makeIff([
        makeCase({
          existing_case_number: "AZ-1",
          debtors: [debtor("Max", "Mustermann", 0)],
          events: [{ code: "Z01", amount: 100, date: "2026-03-01" }],
        }),
      ]),
    );
    expect(errorIds(result)).toContain("R-EXISTING-CASE-DEBTOR");
    expect(errorIds(result)).not.toContain("R-PERSONTYPE-ZERO");
    expect(errorIds(result)).not.toContain("R-ADDRESS-INCOMPLETE");
  });
});

describe("rule machine — date rules", () => {
  it("R-DATE-INVALID: not a real calendar date", () => {
    const result = checkIff(
      makeIff([
        makeCase({ events: [{ code: "H05", amount: 100, date: "2026-02-30", voucher_no: "V1" }] }),
      ]),
    );
    expect(errorIds(result)).toContain("R-DATE-INVALID");
  });

  it("R-DATE-FUTURE: implausibly far in the future (warning)", () => {
    const result = checkIff(
      makeIff([
        makeCase({ events: [{ code: "H05", amount: 100, date: "2032-01-01", voucher_no: "V1" }] }),
      ]),
    );
    expect(warningIds(result)).toContain("R-DATE-FUTURE");
  });

  it("R-DATE-ANCIENT: implausibly old (warning)", () => {
    const result = checkIff(
      makeIff([
        makeCase({ events: [{ code: "H05", amount: 100, date: "1899-12-31", voucher_no: "V1" }] }),
      ]),
    );
    expect(warningIds(result)).toContain("R-DATE-ANCIENT");
  });
});

describe("rule machine — configurable context", () => {
  it("honors a custom name length limit", () => {
    const ctx: RuleContext = { ...defaultRuleContext(), nameMaxLength: 10 };
    const c = makeCase();
    c.debtors[0]!.name.name1 = "X".repeat(11);
    const result = checkIff(makeIff([c]), ctx);
    expect(errorIds(result)).toContain("R-NAME-LENGTH");
  });

  it("honors a custom event-code table", () => {
    const ctx: RuleContext = {
      ...defaultRuleContext(),
      eventCodes: new EventCodeTable([
        { code: "H01", label: "Test", category: "principal", sign: "positive" },
      ]),
    };
    const c = makeCase({
      events: [{ code: "H01", amount: 100, date: "2026-03-01", voucher_no: "V1" }],
    });
    const result = checkIff(makeIff([c]), ctx);
    expect(result.ok).toBe(true);
    const withDefaultCode = makeCase();
    const result2 = checkIff(makeIff([withDefaultCode]), ctx);
    expect(errorIds(result2)).toContain("R-CODE-UNKNOWN");
  });
});
