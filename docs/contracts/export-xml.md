# Export XML — placeholder Fachanwendung format

The real Fachanwendung import format is proprietary and has not been supplied
yet. This document pins the **placeholder** format produced by the
`placeholder-xml` adapter (id `placeholder-xml`, version `0.1-placeholder`)
until real samples arrive; the adapter is the only component that changes then.

- One XML file per signed-off work item, named `<work_item_id>.xml`, holding
  all cases of that item. Batch export bundles these files into a ZIP, one
  folder per work item, plus a root `manifest.json` (item ids, case counts,
  checksums).
- Amounts use dot as the decimal separator with exactly two places
  (`"1200.00"`); dates are ISO `YYYY-MM-DD`; booleans/ids are strings.
- XML declaration `<?xml version="1.0" encoding="UTF-8"?>`, UTF-8, 2-space indent.

## Shape

```xml
<?xml version="1.0" encoding="UTF-8"?>
<caseExport version="1.0" workItemId="item-1">
  <case index="1">
    <client clientNo="4711"/>
    <!-- only present for existing cases; then no debtor elements follow -->
    <existingCaseNumber>AZ-2026-0099</existingCaseNumber>
    <!-- only present for new cases -->
    <debtor persontype="1">
      <legalform></legalform>
      <name firstName="Max" name1="Mustermann" name2="" name3=""/>
      <address street="Musterweg 1" zip="12345" city="Musterstadt" country="DE"/>
    </debtor>
    <!-- only present for a „Schuldnermeinschaft“ -->
    <subdebtors>
      <debtor persontype="1">…</debtor>
    </subdebtors>
    <events>
      <event code="H05" amount="1200.00" date="2026-03-01" voucherNo="RE-2026-041">
        <interest definition="client_setting"/>
      </event>
      <event code="K01" amount="19.35" date="2026-03-02"/>
      <event code="Z01" amount="200.00" date="2026-03-10"/>
      <event code="Z02" amount="-50.00" date="2026-03-11"/>
    </events>
  </case>
  <case index="2">…</case>
</caseExport>
```

## Event codes

Every `event/@code` is a 5-character code from the event-code tables: `H…` =
principal claim (Mahngericht table, e.g. `H05` = „05 -
Dienstleistungsvertrag“), `K…` = cost (`K01` Auskunftskosten, `K02`
Bankrücklastkosten, …), `Z…` = payment or credit (`Z01` Zahlung, `Z02`
Gutschrift — amount must be negative). The table is configuration, editable
in the admin UI; the serializer only mirrors what passed the rule machine.

## Interest

| Definition       | Attributes                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------- |
| `client_setting` | none („Konditionen des Mandanten“ — also implied when the IFF omits interest on a principal claim) |
| `fixed`          | `ratePct`, `startDate`, `actualAmount`                                                             |
| `variable`       | `factorPct`, `startDate`, `actualAmount`                                                           |

## Conversion-time errors

`SerializerAdapter.check()` runs the rule machine; conversion itself may
still fail (adapter-specific). Both kinds of findings surface with the same
severity semantics as rule violations (`{rule_id, case_index, path, severity,
message}`) and feed the same agent rectification loop and review UI.
