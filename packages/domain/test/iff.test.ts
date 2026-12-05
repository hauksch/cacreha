import { describe, expect, it } from "vitest";
import { isMoneyAmount, parseIff } from "../src/iff.ts";

/** Fixture type with widened literals so tests can build invalid documents. */
interface IffLike {
  iff_version: string;
  work_item_id: string;
  cases: Array<{
    clientno: string;
    existing_case_number: string | null;
    debtor: {
      name: { first_name: string; name1: string; name2: string; name3: string };
      persontype: number;
      legalform: string;
      address: { street: string; zip: string; city: string; country: string };
    } | null;
    subdebtors: Array<{
      name: { first_name: string; name1: string; name2: string; name3: string };
      persontype: number;
      legalform: string;
      address: { street: string; zip: string; city: string; country: string };
    }>;
    events: Array<{
      code: string;
      amount: number;
      date: string;
      voucher_no?: string;
      interest?: unknown;
    }>;
  }>;
}

function validIff(): IffLike {
  return {
    iff_version: "1.0",
    work_item_id: "item-1",
    cases: [
      {
        clientno: "4711",
        existing_case_number: null,
        debtor: {
          name: { first_name: "Max", name1: "Mustermann", name2: "", name3: "" },
          persontype: 1,
          legalform: "",
          address: { street: "Musterweg 1", zip: "12345", city: "Musterstadt", country: "DE" },
        },
        subdebtors: [],
        events: [
          { code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" },
          { code: "K01", amount: 19.35, date: "2026-03-02" },
          { code: "Z01", amount: 200, date: "2026-03-10" },
        ],
      },
    ],
  };
}

describe("iff schema", () => {
  it("accepts a valid IFF", () => {
    const result = parseIff(validIff());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.iff.cases[0]?.events).toHaveLength(3);
    }
  });

  it("rejects an unknown event code prefix", () => {
    const iff = validIff();
    iff.cases[0]!.events[0]!.code = "X99";
    const result = parseIff(iff);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.some((i) => i.path.includes("code"))).toBe(true);
  });

  it("rejects event codes longer than 5 characters", () => {
    const iff = validIff();
    iff.cases[0]!.events[0]!.code = "H12345";
    expect(parseIff(iff).ok).toBe(false);
  });

  it("accepts a 5-character event code", () => {
    const iff = validIff();
    iff.cases[0]!.events[0]!.code = "H1234";
    expect(parseIff(iff).ok).toBe(true);
  });

  it("rejects amounts with more than two decimal places", () => {
    const iff = validIff();
    iff.cases[0]!.events[0]!.amount = 19.999;
    const result = parseIff(iff);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.some((i) => i.path.includes("amount"))).toBe(true);
  });

  it("rejects an interest definition missing its rate", () => {
    const iff = validIff();
    iff.cases[0]!.events[0]!.interest = {
      definition: "fixed",
      start_date: "2026-03-01",
      actual_amount: 10,
    };
    expect(parseIff(iff).ok).toBe(false);
  });

  it("accepts variable interest with factor", () => {
    const iff = validIff();
    iff.cases[0]!.events[0]!.interest = {
      definition: "variable",
      factor_pct: 5,
      start_date: "2026-03-01",
      actual_amount: 10.5,
    };
    expect(parseIff(iff).ok).toBe(true);
  });

  it("rejects an empty cases array", () => {
    const iff = validIff();
    iff.cases = [];
    expect(parseIff(iff).ok).toBe(false);
  });

  it("rejects a wrong iff_version", () => {
    const iff = validIff();
    iff.iff_version = "2.0";
    expect(parseIff(iff).ok).toBe(false);
  });
});

describe("isMoneyAmount", () => {
  it.each([
    [0, true],
    [1200, true],
    [19.35, true],
    [-50.0, true],
    [19.999, false],
    [0.005, false],
    [Number.NaN, false],
    [Number.POSITIVE_INFINITY, false],
  ])("isMoneyAmount(%p) === %p", (value, expected) => {
    expect(isMoneyAmount(value as number)).toBe(expected);
  });
});
