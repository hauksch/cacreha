import type { Iff } from "../src/iff.ts";

/** Canonical valid single-case IFF used across package test suites. */
export function validIffDocument(workItemId = "item-1"): Iff {
  return {
    iff_version: "1.0",
    work_item_id: workItemId,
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
        events: [{ code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" }],
      },
    ],
  };
}
