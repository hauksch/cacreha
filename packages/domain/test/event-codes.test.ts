import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_CODES, defaultEventCodeTable, EventCodeTable } from "../src/event-codes.ts";

describe("event-code table", () => {
  it("resolves H05 to the Dienstleistungsvertrag principal claim", () => {
    const entry = defaultEventCodeTable.lookup("H05");
    expect(entry).toBeDefined();
    expect(entry?.label).toBe("05 - Dienstleistungsvertrag");
    expect(entry?.category).toBe("principal");
    expect(entry?.sign).toBe("positive");
  });

  it("resolves cost codes starting with K", () => {
    expect(defaultEventCodeTable.category("K01")).toBe("cost");
    expect(defaultEventCodeTable.lookup("K01")?.label).toBe("Auskunftskosten");
    expect(defaultEventCodeTable.lookup("K02")?.label).toBe("Bankrücklastkosten");
  });

  it("resolves payment/credit codes starting with Z", () => {
    expect(defaultEventCodeTable.category("Z01")).toBe("payment_credit");
    expect(defaultEventCodeTable.lookup("Z01")?.sign).toBe("positive");
    expect(defaultEventCodeTable.lookup("Z02")?.label).toBe("Gutschrift");
    expect(defaultEventCodeTable.lookup("Z02")?.sign).toBe("negative");
  });

  it("returns undefined for unknown codes", () => {
    expect(defaultEventCodeTable.lookup("H99")).toBeUndefined();
    expect(defaultEventCodeTable.lookup("ZZZZZ")).toBeUndefined();
  });

  it("constructs from custom entries", () => {
    const table = new EventCodeTable([
      { code: "H99", label: "Test", category: "principal", sign: "positive" },
    ]);
    expect(table.lookup("H99")?.label).toBe("Test");
    expect(table.lookup("H05")).toBeUndefined();
  });

  it("default entries are internally consistent: codes match the prefix regex, categories match prefixes, codes unique", () => {
    const seen = new Set<string>();
    for (const entry of DEFAULT_EVENT_CODES) {
      expect(entry.code).toMatch(/^[HKZ]\d{1,4}$/);
      expect(seen.has(entry.code)).toBe(false);
      seen.add(entry.code);
      const prefix = entry.code[0];
      if (prefix === "H") expect(entry.category).toBe("principal");
      if (prefix === "K") expect(entry.category).toBe("cost");
      if (prefix === "Z") expect(entry.category).toBe("payment_credit");
    }
    expect(seen.has("H05")).toBe(true);
  });
});
