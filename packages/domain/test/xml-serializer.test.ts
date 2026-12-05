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
        debtor: {
          name: { first_name: "Max", name1: "Mustermann", name2: "", name3: "" },
          persontype: 1,
          legalform: "",
          address: { street: "Musterweg 1", zip: "12345", city: "Musterstadt", country: "DE" },
        },
        subdebtors: [],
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
        debtor: null,
        subdebtors: [],
        events: [{ code: "Z01", amount: 500, date: "2026-03-12" }],
      },
    ],
  };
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

  it("escapes XML-special characters in content", () => {
    const iff = sampleIff();
    iff.cases[0]!.debtor!.name.name1 = "Müller & <Söhne>";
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
    broken.cases[0]!.debtor!.persontype = 0;
    const result = placeholderXmlAdapter.check(broken);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.rule_id === "R-PERSONTYPE-ZERO")).toBe(true);
  });
});
