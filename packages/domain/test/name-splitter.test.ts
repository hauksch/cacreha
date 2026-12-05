import { describe, expect, it } from "vitest";
import {
  deriveSgDebtorName,
  MAX_NAME_FIELD_LENGTH,
  packSegments,
  splitFullName,
} from "../src/name-splitter.ts";

describe("packSegments", () => {
  it("fits segments into one field when they share boundaries", () => {
    expect(packSegments("", " ", ["Müller", "Schmidt"])).toEqual(["Müller Schmidt"]);
  });

  it("glues the prefix to the first field and joins with the separator", () => {
    expect(packSegments("SG", "", ["Müller", "Meyer"])).toEqual(["SGMüllerMeyer"]);
    expect(packSegments("SG ", " + ", ["Müller", "Meyer"])).toEqual(["SG Müller + Meyer"]);
  });

  it("spills overflow into the next field at a boundary", () => {
    const a = "A".repeat(20);
    const b = "B".repeat(20);
    expect(packSegments("SG", "", [a, b])).toEqual([`SG${a}`, b]);
    expect(packSegments("SG ", " + ", [a, b])).toEqual([`SG ${a}`, b]);
  });

  it("returns null when a single segment exceeds the limit", () => {
    expect(packSegments("", "", ["X".repeat(41)])).toBeNull();
  });

  it("accepts a segment of exactly the limit", () => {
    expect(packSegments("", "", ["X".repeat(40)])).toEqual(["X".repeat(40)]);
  });

  it("returns null when prefix + first segment overflows an empty first field", () => {
    expect(packSegments("SG", "", ["X".repeat(39)])).toBeNull();
    expect(packSegments("SG ", "", ["X".repeat(39)])).toBeNull();
  });

  it("returns null when nothing fits into the three surname fields", () => {
    const segments = Array.from({ length: 7 }, () => "Y".repeat(20));
    expect(packSegments("SG", "", segments)).toBeNull();
  });
});

describe("deriveSgDebtorName", () => {
  it("joins surnames with spaces and a plus after the SG prefix", () => {
    expect(deriveSgDebtorName(["Müller", "Meyer"])).toEqual({
      first_name: "",
      name1: "SG Müller + Meyer",
      name2: "",
      name3: "",
    });
  });

  it("breaks across name2/name3 at surname boundaries", () => {
    const name = deriveSgDebtorName(["Klein", "Großmann", "Winter", "Sommerfeld"]);
    expect(name).not.toBeNull();
    const joined = [name?.name1, name?.name2, name?.name3].filter(Boolean).join(" + ");
    expect(joined).toBe("SG Klein + Großmann + Winter + Sommerfeld");
    for (const field of [name?.name1, name?.name2, name?.name3]) {
      expect(field?.length).toBeLessThanOrEqual(MAX_NAME_FIELD_LENGTH);
    }
  });

  it("is deterministic regardless of spacing in the input", () => {
    expect(deriveSgDebtorName([" Müller ", "Meyer"])).toEqual(
      deriveSgDebtorName(["Müller", "Meyer"]),
    );
  });

  it("returns null when the names cannot fit", () => {
    const long = Array.from({ length: 8 }, () => "Z".repeat(30));
    expect(deriveSgDebtorName(long)).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(deriveSgDebtorName([])).toBeNull();
  });
});

describe("splitFullName", () => {
  it("splits a simple German name", () => {
    expect(splitFullName("Max Mustermann")).toEqual({
      first_name: "Max",
      name1: "Mustermann",
      name2: "",
      name3: "",
    });
  });

  it("keeps multiple given names in first_name", () => {
    expect(splitFullName("Max Anna Mustermann")).toEqual({
      first_name: "Max Anna",
      name1: "Mustermann",
      name2: "",
      name3: "",
    });
  });

  it("packs a long hyphenated surname across fields at hyphen boundaries", () => {
    const surname = "Müller-Schmidt-Brandenburg-Kettenheim-Waldesruh";
    expect(surname.length).toBeGreaterThan(MAX_NAME_FIELD_LENGTH);
    const name = splitFullName(`Hans ${surname}`);
    expect(name).not.toBeNull();
    const rejoined = `${name?.name1}${name?.name2}${name?.name3}`;
    expect(rejoined).toBe(surname);
    for (const field of [name?.name1, name?.name2, name?.name3]) {
      expect(field?.length).toBeLessThanOrEqual(MAX_NAME_FIELD_LENGTH);
    }
    expect(name?.first_name).toBe("Hans");
  });

  it("splits a single-token name into name1", () => {
    expect(splitFullName("Einzelname")).toEqual({
      first_name: "",
      name1: "Einzelname",
      name2: "",
      name3: "",
    });
  });

  it("returns null when first_name overflows the limit", () => {
    expect(splitFullName(`${"A".repeat(41)} Nachname`)).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(splitFullName("   ")).toBeNull();
  });
});
