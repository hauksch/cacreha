import { describe, expect, it } from "vitest";
import { classifyPersontype } from "../src/persontype.ts";

describe("classifyPersontype", () => {
  it.each([
    // 4 — everything ending with „GmbH & Co. KG“, separator/case variants included
    ["Mustermann Handels GmbH & Co. KG", "", 4],
    ["Muster GmbH und Co. KG", "", 4],
    ["muster gmbh & co kg", "", 4],
    ["A B C Vermietung GmbH & Co. KG", "GmbH & Co. KG", 4],
    // 3 — Einzelunternehmer
    ["Max Mustermann e.K.", "", 3],
    ["Max Mustermann", "Einzelunternehmer", 3],
    ["Petra Beispiel e.K", "", 3],
    // 5 — every other legal form
    ["Musterhandel GmbH", "", 5],
    ["Muster AG", "", 5],
    ["Muster UG (haftungsbeschränkt)", "", 5],
    ["Beispiel GbR", "", 5],
    ["Handel oHG", "", 5],
    ["Muster KG", "", 5],
    ["Wohltätigkeitsverein e.V.", "", 5],
    // natural persons
    ["Max Mustermann", "", 0],
    ["Max Mustermann", "", 0],
  ])("classify(%j, legalform=%j) === %i", (name, legalform, expected) => {
    expect(classifyPersontype({ name, legalform })).toBe(expected);
  });

  it("prefers GmbH & Co. KG over the bare GmbH/KG markers", () => {
    expect(classifyPersontype({ name: "X GmbH & Co. KG" })).toBe(4);
  });

  it("uses salutation only when no legal form applies", () => {
    expect(classifyPersontype({ name: "Mustermann", salutation: "male" })).toBe(1);
    expect(classifyPersontype({ name: "Mustermann", salutation: "female" })).toBe(2);
    expect(classifyPersontype({ name: "Mustermann GmbH", salutation: "female" })).toBe(5);
    expect(classifyPersontype({ name: "Mustermann" })).toBe(0);
  });

  it("returns unknown for empty input", () => {
    expect(classifyPersontype({})).toBe(0);
    expect(classifyPersontype({ name: "", legalform: "" })).toBe(0);
  });
});
