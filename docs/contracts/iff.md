# IFF — Intermediate Import Format v1.0

The IFF is the structured JSON the agent produces (via the `submit_iff` tool)
and the only input to the rule machine and the export serializers. The
published contract is [`iff.schema.json`](./iff.schema.json) (JSON Schema
draft 2020-12), generated from the zod schema in
`packages/domain/src/iff.ts` — that module is the single source of truth;
run `npm run contracts:generate` after schema changes.

## Overview

```json
{
  "iff_version": "1.0",
  "work_item_id": "item-1",
  "cases": [
    {
      "clientno": "4711",
      "existing_case_number": null,
      "debtor": {
        "name": { "first_name": "Max", "name1": "Mustermann", "name2": "", "name3": "" },
        "persontype": 1,
        "legalform": "",
        "address": {
          "street": "Musterweg 1",
          "zip": "12345",
          "city": "Musterstadt",
          "country": "DE"
        }
      },
      "subdebtors": [],
      "events": [
        {
          "code": "H05",
          "amount": 1200.0,
          "date": "2026-03-01",
          "voucher_no": "RE-2026-041",
          "interest": { "definition": "client_setting" }
        },
        { "code": "K01", "amount": 19.35, "date": "2026-03-02" },
        { "code": "Z01", "amount": 200.0, "date": "2026-03-10" },
        { "code": "Z02", "amount": -50.0, "date": "2026-03-11" }
      ]
    }
  ]
}
```

## Field semantics

- **`clientno`** — the „Gläubiger“ (client/creditor) as configured in the
  harness; must exist in the clients table.
- **`existing_case_number`** — set (string) ⇒ the case already exists in the
  Fachanwendung; no `debtor`/`subdebtors` are required (and not allowed).
  `null` ⇒ new case, `debtor` required.
- **`debtor`** — the main debtor. For a „Schuldnermeinschaft“ (joint debtors)
  this is the composite: `name.name1` = `"SG" + surname1 + surname2 + …`,
  packed across `name1/name2/name3` at surname boundaries. Each of the four
  name fields holds at most 40 characters (letterhead limit); packing breaks
  only at sensible points and never truncates. `persontype` 0 is tolerated
  **only** for this composite debtor.
- **`subdebtors`** — the real persons behind a composite `debtor`.
- **`persontype`** — `0` unknown, `1` man, `2` woman, `3` „Einzelunternehmer“,
  `4` everything ending with „GmbH & Co. KG“, `5` every other legal form.
- **`events`** — every event carries a 5-character `code` from the event-code
  tables (`H…` principal claim from the Mahngericht table, `K…` costs,
  `Z…` payments/credits), an `amount` (euros, ≤ 2 decimals), an ISO `date`,
  optionally `voucher_no` (principal claims usually have one) and `interest`.
  **`Z02` (Gutschrift) amounts must be negative** — credits are booked like
  principal claims and reduce the claim side.
- **`interest`** — `client_setting` (the client's configured „Konditionen“,
  the default; omission on a principal claim means the same), `fixed`
  (`rate_pct`, `start_date`, `actual_amount`) or `variable` (`factor_pct`,
  `start_date`, `actual_amount`); the factor is usually 5 % for natural
  persons and 9 % for legal persons.

## Validation

Layered: JSON Schema (`iff.schema.json`) first, then the domain rule machine
in `packages/domain/src/rules.ts`. Rule findings are structured
`{rule_id, case_index, path, severity: "error" | "warning", message}` —
errors block export, warnings surface in review. See `rules.ts` for the
current rule ids (e.g. `R-PRINCIPAL-POSITIVE`, `R-BALANCE-EXCEEDED`,
`R-PERSONTYPE-ZERO`, `R-NAME-LENGTH`). Rule checks for **existing** cases
skip debtor/address/persontype rules and only apply the balance check when a
principal claim is present locally (standing claims live in the
Fachanwendung).
