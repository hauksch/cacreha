import { XMLBuilder } from "fast-xml-parser";
import { type Address, type Debtor, type Iff, Persontype } from "./iff.ts";
import { deriveSgDebtorName, MAX_NAME_FIELD_LENGTH } from "./name-splitter.ts";
import {
  checkIff,
  defaultRuleContext,
  type RuleCheckResult,
  type RuleContext,
  type RuleViolation,
} from "./rules.ts";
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

/**
 * Derives the composite „Schuldnermeinschaft“ main debtor from two or more
 * debtors: name „SG“ + surname list (see deriveSgDebtorName), persontype 0,
 * address of the first debtor. The IFF itself never carries this debtor.
 */
export function deriveSgDebtor(debtors: Debtor[]): Debtor | null {
  if (debtors.length < 2) return null;
  const name = deriveSgDebtorName(
    debtors.map((d) => d.name.name1),
    MAX_NAME_FIELD_LENGTH,
  );
  if (name === null) return null;
  return {
    name,
    persontype: Persontype.Unknown,
    legalform: "",
    address: debtors[0]!.address,
  };
}

export const placeholderXmlAdapter: SerializerAdapter = {
  id: "placeholder-xml",
  version: "0.1-placeholder",
  check(iff, ctx: RuleContext = defaultRuleContext()): RuleCheckResult {
    const base = checkIff(iff, ctx);
    if (!base.ok) return base;
    // Adapter-specific conversion check: the derived SG name must fit the
    // letterhead fields, otherwise the case cannot be converted.
    const violations: RuleViolation[] = [];
    iff.cases.forEach((c, caseIndex) => {
      if (c.debtors.length > 1 && deriveSgDebtor(c.debtors) === null) {
        violations.push({
          rule_id: "R-SG-NAME-OVERFLOW",
          case_index: caseIndex,
          path: `${`cases[${caseIndex}]`}.debtors`,
          severity: "error",
          message: "surnames of the Schuldnermeinschaft do not fit into the SG letterhead fields",
        });
      }
    });
    return {
      ...base,
      ok: violations.length === 0,
      violations: [...base.violations, ...violations],
    };
  },
  serialize(iff: Iff): SerializeResult {
    const doc = {
      caseExport: {
        "@_version": "1.0",
        "@_workItemId": iff.work_item_id,
        case: iff.cases.map((c, index) => {
          // One debtor is carried as-is; a Schuldnermeinschaft derives the
          // composite main debtor deterministically here.
          const main = c.debtors.length > 1 ? deriveSgDebtor(c.debtors) : (c.debtors[0] ?? null);
          return {
            "@_index": String(index + 1),
            client: { "@_clientNo": c.clientno },
            ...(c.existing_case_number !== null
              ? { existingCaseNumber: { "#text": c.existing_case_number } }
              : {}),
            ...(main !== null ? { debtor: debtorToXml(main) } : {}),
            ...(c.debtors.length > 1 ? { subdebtors: { debtor: c.debtors.map(debtorToXml) } } : {}),
            events: { event: c.events.map(eventToXml) },
          };
        }),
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
