/**
 * Event-code tables. Every IFF event carries a 5-character code whose first
 * letter identifies the category: `H` = Hauptforderung (principal claim),
 * `K` = Kosten (cost), `Z` = Zahlung/Gutschrift (payment/credit).
 *
 * The defaults below are seed data, editable per deployment via the admin UI
 * (stored per client-facing config, not hard-coded business logic). The `H`
 * table follows the Mahngericht principal-claim table („Tabelle der
 * Hauptforderungen“); only H05 is confirmed by the product owner so far — the
 * remaining H entries are seed placeholders to be replaced with the official
 * table, never authoritative business facts.
 */

export type EventCategory = "principal" | "cost" | "payment_credit";

/** Expected amount sign for a code; `null` = unconstrained. */
export type EventSign = "positive" | "negative";

export interface EventCodeEntry {
  code: string;
  label: string;
  category: EventCategory;
  sign: EventSign | null;
}

export const DEFAULT_EVENT_CODES: EventCodeEntry[] = [
  // H — Hauptforderungen (seed; H05 confirmed, others pending the official table)
  { code: "H01", label: "01 - Darlehen", category: "principal", sign: "positive" },
  { code: "H02", label: "02 - Kaufvertrag", category: "principal", sign: "positive" },
  { code: "H03", label: "03 - Werkvertrag", category: "principal", sign: "positive" },
  { code: "H04", label: "04 - Miete", category: "principal", sign: "positive" },
  { code: "H05", label: "05 - Dienstleistungsvertrag", category: "principal", sign: "positive" },
  { code: "H06", label: "06 - Valutadarlehen", category: "principal", sign: "positive" },
  { code: "H07", label: "07 - Schadensersatz", category: "principal", sign: "positive" },
  { code: "H08", label: "08 - sonstige", category: "principal", sign: "positive" },
  // K — Kosten
  { code: "K01", label: "Auskunftskosten", category: "cost", sign: "positive" },
  { code: "K02", label: "Bankrücklastkosten", category: "cost", sign: "positive" },
  { code: "K03", label: "sonstige Kosten", category: "cost", sign: "positive" },
  // Z — Zahlungen und Gutschriften
  { code: "Z01", label: "Zahlung", category: "payment_credit", sign: "positive" },
  { code: "Z02", label: "Gutschrift", category: "payment_credit", sign: "negative" },
];

export class EventCodeTable {
  readonly #byCode: Map<string, EventCodeEntry>;

  constructor(entries: EventCodeEntry[]) {
    this.#byCode = new Map(entries.map((entry) => [entry.code, entry]));
  }

  static withDefaults(): EventCodeTable {
    return new EventCodeTable(DEFAULT_EVENT_CODES);
  }

  get entries(): EventCodeEntry[] {
    return [...this.#byCode.values()];
  }

  lookup(code: string): EventCodeEntry | undefined {
    return this.#byCode.get(code);
  }

  category(code: string): EventCategory | undefined {
    return this.#byCode.get(code)?.category;
  }
}

export const defaultEventCodeTable = EventCodeTable.withDefaults();
