import { XMLParser } from "fast-xml-parser";
import { describe, expect, it } from "vitest";
import type { Iff } from "../src/iff.ts";
import { placeholderXmlAdapter } from "../src/xml-serializer.ts";

function sampleIff(): Iff {
  return {
    iff_version: "1.0",
    work_item_id: "item-1",
    cases: [
      {
        clientno: "4711",
        existing_case_number: null,
        debtors: [
          {
            name: { first_name: "Max", name1: "Mustermann", name2: "", name3: "" },
            persontype: 1,
            legalform: "",
            address: { street: "Musterweg 1", zip: "12345", city: "Musterstadt", country: "DE" },
          },
        ],
        events: [
          {
            code: "H05",
            amount: 1200,
            date: "2026-03-01",
            voucher_no: "RE-2026-041",
            interest: { definition: "client_setting" },
          },
          { code: "K01", amount: 19.35, date: "2026-03-02" },
          { code: "Z01", amount: 200, date: "2026-03-10" },
          { code: "Z02", amount: -50, date: "2026-03-11" },
        ],
      },
      {
        clientno: "4712",
        existing_case_number: "AZ-2026-0099",
        debtors: [],
        events: [{ code: "Z01", amount: 500, date: "2026-03-12" }],
      },
    ],
  };
}

function schuldnermeinschaftIff(): Iff {
  const iff = sampleIff();
  iff.cases = [
    {
      clientno: "4711",
      existing_case_number: null,
      debtors: [
        {
          name: { first_name: "Max", name1: "Müller", name2: "", name3: "" },
          persontype: 1,
          legalform: "",
          address: { street: "Musterallee 3", zip: "12345", city: "Musterstadt", country: "DE" },
        },
        {
          name: { first_name: "Ursula Maria", name1: "Müller-Brandenburger", name2: "", name3: "" },
          persontype: 2,
          legalform: "",
          address: { street: "Musterallee 3", zip: "12345", city: "Musterstadt", country: "DE" },
        },
      ],
      events: [{ code: "H02", amount: 800, date: "2026-03-01", voucher_no: "RE-2026-150" }],
    },
  ];
  return iff;
}

describe("placeholder XML serializer", () => {
  it("produces one XML file named after the work item", () => {
    const result = placeholderXmlAdapter.serialize(sampleIff());
    expect(result.files).toHaveLength(1);
    expect(result.files[0]?.name).toBe("item-1.xml");
    expect(result.files[0]?.content).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  });

  it("round-trips the document structure", () => {
    const result = placeholderXmlAdapter.serialize(sampleIff());
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
    const doc = parser.parse(result.files[0]?.content ?? "");

    const exportRoot = doc.caseExport;
    expect(exportRoot["@_version"]).toBe("1.0");
    expect(exportRoot["@_workItemId"]).toBe("item-1");

    const cases = Array.isArray(exportRoot.case) ? exportRoot.case : [exportRoot.case];
    expect(cases).toHaveLength(2);

    const [first, second] = cases;
    expect(first.client["@_clientNo"]).toBe("4711");
    expect(first.debtor["@_persontype"]).toBe("1");
    expect(first.debtor.name["@_firstName"]).toBe("Max");
    expect(first.debtor.address["@_zip"]).toBe("12345");
    const events = Array.isArray(first.events.event) ? first.events.event : [first.events.event];
    expect(events).toHaveLength(4);
    expect(events[0]["@_code"]).toBe("H05");
    expect(events[0]["@_amount"]).toBe("1200.00");
    expect(events[0]["@_voucherNo"]).toBe("RE-2026-041");
    expect(events[0].interest["@_definition"]).toBe("client_setting");
    expect(events[3]["@_amount"]).toBe("-50.00");

    expect(second.existingCaseNumber).toBe("AZ-2026-0099");
    expect(second.debtor).toBeUndefined();
  });

  it("derives the composite SG main debtor for a Schuldnermeinschaft", () => {
    const result = placeholderXmlAdapter.serialize(schuldnermeinschaftIff());
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
    const doc = parser.parse(result.files[0]?.content ?? "");
    const first = Array.isArray(doc.caseExport.case) ? doc.caseExport.case[0] : doc.caseExport.case;

    // main debtor is the deterministic SG composite
    expect(first.debtor["@_persontype"]).toBe("0");
    expect(first.debtor.name["@_name1"]).toBe("SG Müller + Müller-Brandenburger");
    // the real persons are carried as subdebtors
    const subdebtors = Array.isArray(first.subdebtors.debtor)
      ? first.subdebtors.debtor
      : [first.subdebtors.debtor];
    expect(subdebtors).toHaveLength(2);
    expect(subdebtors[0]["name"]["@_firstName"]).toBe("Max");
  });

  it("check() reports an SG name overflow as a conversion error", () => {
    const iff = schuldnermeinschaftIff();
    // One extremely long surname pair that cannot fit the letterhead fields.
    iff.cases[0]!.debtors = [
      {
        ...iff.cases[0]!.debtors[0]!,
        name: { ...iff.cases[0]!.debtors[0]!.name, name1: "X".repeat(38) },
      },
      {
        ...iff.cases[0]!.debtors[1]!,
        name: { ...iff.cases[0]!.debtors[1]!.name, name1: "Y".repeat(38) },
      },
    ];
    const result = placeholderXmlAdapter.check(iff);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.rule_id === "R-SG-NAME-OVERFLOW")).toBe(true);
  });

  it("escapes XML-special characters in content", () => {
    const iff = sampleIff();
    iff.cases[0]!.debtors[0]!.name.name1 = "Müller & <Söhne>";
    const result = placeholderXmlAdapter.serialize(iff);
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_" });
    const doc = parser.parse(result.files[0]?.content ?? "");
    const firstCase = Array.isArray(doc.caseExport.case)
      ? doc.caseExport.case[0]
      : doc.caseExport.case;
    expect(firstCase.debtor.name["@_name1"]).toBe("Müller & <Söhne>");
    expect(result.files[0]?.content).toContain("&amp;");
  });

  it("check() matches the rule machine result", () => {
    const broken = sampleIff();
    broken.cases[0]!.debtors[0]!.persontype = 0;
    const result = placeholderXmlAdapter.check(broken);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.rule_id === "R-PERSONTYPE-ZERO")).toBe(true);
  });
});
