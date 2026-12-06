import type { Case, Iff, Persontype } from "@cch/domain";

/**
 * Built-in conversion test suite: deterministic IFF samples covering the
 * shapes a Fachanwendung converter must handle. The admin test endpoint runs
 * each sample through the configured script and validates the output against
 * the uploaded XSD.
 */

export interface SuiteSample {
  name: string;
  description: string;
  iff: Iff;
}

const ADDR = { street: "Musterweg 1", zip: "12345", city: "Musterstadt", country: "DE" };

const debtor = (
  first_name: string,
  name1: string,
  persontype: Persontype,
  street = ADDR.street,
): Case["debtors"][number] => ({
  name: { first_name, name1, name2: "", name3: "" },
  persontype,
  legalform: "",
  address: { ...ADDR, street },
});

const sample = (cases: Case[]): Iff => ({
  iff_version: "1.0",
  work_item_id: "suite-item",
  cases,
});

export function conversionTestSuite(): SuiteSample[] {
  return [
    {
      name: "ein-debitor",
      description: "Standardfall: ein Debitor, eine Hauptforderung mit Belegnr.",
      iff: sample([
        {
          clientno: "4711",
          existing_case_number: null,
          debtors: [debtor("Max", "Mustermann", 1)],
          events: [{ code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" }],
        },
      ]),
    },
    {
      name: "schuldnermeinschaft",
      description:
        "Zwei Debitoren — der komposite SG-Hauptdebitor muss abgeleitet werden (helpers.sgDebtor).",
      iff: sample([
        {
          clientno: "4711",
          existing_case_number: null,
          debtors: [
            debtor("Max", "Müller", 1, "Musterallee 3"),
            debtor("Ursula Maria", "Müller-Brandenburger", 2, "Musterallee 3"),
          ],
          events: [{ code: "H02", amount: 800, date: "2026-02-20", voucher_no: "RE-2026-150" }],
        },
      ]),
    },
    {
      name: "bestandsfall",
      description: "Zahlung auf bestehendes Aktenzeichen — ohne Schuldner-Objekte.",
      iff: sample([
        {
          clientno: "4711",
          existing_case_number: "202618774",
          debtors: [],
          events: [{ code: "Z01", amount: 250, date: "2026-03-05" }],
        },
      ]),
    },
    {
      name: "gutschrift",
      description: "Hauptforderung mit negativer Gutschrift (Z02) — Beträge mit Vorzeichen.",
      iff: sample([
        {
          clientno: "4711",
          existing_case_number: null,
          debtors: [debtor("Erika", "Musterfrau", 2)],
          events: [
            { code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" },
            { code: "Z02", amount: -50, date: "2026-03-10" },
          ],
        },
      ]),
    },
    {
      name: "kosten-und-zinsen",
      description: "Kostenereignis (K01) und feste Zinsdefinition zusätzlich zur Hauptforderung.",
      iff: sample([
        {
          clientno: "4711",
          existing_case_number: null,
          debtors: [debtor("Klaus", "Beispieler", 5)],
          events: [
            {
              code: "H05",
              amount: 600,
              date: "2026-03-02",
              voucher_no: "RE-2026-202",
              interest: {
                definition: "fixed",
                rate_pct: 5,
                start_date: "2026-03-03",
                actual_amount: 600,
              },
            },
            { code: "K01", amount: 25, date: "2026-03-04" },
          ],
        },
      ]),
    },
  ];
}
