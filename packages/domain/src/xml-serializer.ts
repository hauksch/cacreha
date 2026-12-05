import { XMLBuilder } from "fast-xml-parser";
import type { Address, Debtor, Iff } from "./iff.ts";
import { checkIff, defaultRuleContext, type RuleContext } from "./rules.ts";
import type { SerializeResult, SerializerAdapter } from "./serializer.ts";

/**
 * Placeholder Fachanwendung XML serializer. Implements the shape documented in
 * `docs/contracts/export-xml.md`; will be replaced by the real proprietary
 * format behind the same `SerializerAdapter` interface.
 */

const XML_DECLARATION = `<?xml version="1.0" encoding="UTF-8"?>`;

const builder = new XMLBuilder({
  format: true,
  indentBy: "  ",
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
});

export const placeholderXmlAdapter: SerializerAdapter = {
  id: "placeholder-xml",
  version: "0.1-placeholder",
  check(iff, ctx: RuleContext = defaultRuleContext()) {
    return checkIff(iff, ctx);
  },
  serialize(iff: Iff): SerializeResult {
    const doc = {
      caseExport: {
        "@_version": "1.0",
        "@_workItemId": iff.work_item_id,
        case: iff.cases.map((c, index) => ({
          "@_index": String(index + 1),
          client: { "@_clientNo": c.clientno },
          ...(c.existing_case_number !== null
            ? { existingCaseNumber: { "#text": c.existing_case_number } }
            : {}),
          ...(c.debtor !== null ? { debtor: debtorToXml(c.debtor) } : {}),
          ...(c.subdebtors.length > 0
            ? { subdebtors: { debtor: c.subdebtors.map(debtorToXml) } }
            : {}),
          events: { event: c.events.map(eventToXml) },
        })),
      },
    };
    const body = builder.build(doc);
    return { files: [{ name: `${iff.work_item_id}.xml`, content: `${XML_DECLARATION}\n${body}` }] };
  },
};

function debtorToXml(d: Debtor) {
  return {
    "@_persontype": String(d.persontype),
    legalform: { "#text": d.legalform },
    name: {
      "@_firstName": d.name.first_name,
      "@_name1": d.name.name1,
      "@_name2": d.name.name2,
      "@_name3": d.name.name3,
    },
    address: addressToXml(d.address),
  };
}

function addressToXml(a: Address) {
  return {
    "@_street": a.street,
    "@_zip": a.zip,
    "@_city": a.city,
    "@_country": a.country,
  };
}

function eventToXml(ev: {
  code: string;
  amount: number;
  date: string;
  voucher_no?: string;
  interest?: unknown;
}) {
  return {
    "@_code": ev.code,
    "@_amount": ev.amount.toFixed(2),
    "@_date": ev.date,
    ...(ev.voucher_no !== undefined ? { "@_voucherNo": ev.voucher_no } : {}),
    ...(ev.interest !== undefined ? { interest: interestToXml(ev.interest) } : {}),
  };
}

function interestToXml(interest: unknown) {
  const i = interest as {
    definition: string;
    rate_pct?: number;
    factor_pct?: number;
    start_date?: string;
    actual_amount?: number;
  };
  switch (i.definition) {
    case "client_setting":
      return { "@_definition": "client_setting" };
    case "fixed":
      return {
        "@_definition": "fixed",
        "@_ratePct": i.rate_pct?.toFixed(2),
        "@_startDate": i.start_date,
        "@_actualAmount": i.actual_amount?.toFixed(2),
      };
    case "variable":
      return {
        "@_definition": "variable",
        "@_factorPct": i.factor_pct?.toFixed(2),
        "@_startDate": i.start_date,
        "@_actualAmount": i.actual_amount?.toFixed(2),
      };
    default:
      throw new Error(`unknown interest definition`);
  }
}
