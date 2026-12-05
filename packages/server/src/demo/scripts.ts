import {
  type FauxResponseStep,
  fauxAssistantMessage,
  fauxToolCall,
  type JsonObject,
} from "@earendil-works/pi-ai";

/**
 * The six demo scenarios. Every submit_iff payload is rule-machine-valid
 * unless its beat is an intentional rejection; tool calls reference doc-ids
 * and search terms that genuinely exist in the ingested fixtures.
 */

export interface DemoScript {
  /** Stored on the item as `metadata.demo_script`. */
  key: string;
  responses: FauxResponseStep[];
  /** Scripted `ask_user` replies, consumed in order (auto-answer fallback). */
  askUserReplies: string[];
}

const ADDR_DE = { street: "", zip: "12345", city: "Musterstadt", country: "DE" };

const rechnungIff = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Max", name1: "Mustermann", name2: "", name3: "" },
        persontype: 1,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterweg 1" },
      },
      subdebtors: [],
      events: [{ code: "H05", amount: 1200, date: "2026-03-01", voucher_no: "RE-2026-041" }],
    },
  ],
};

const scanIff = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Erika", name1: "Musterfrau", name2: "", name3: "" },
        persontype: 2,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterweg 2" },
      },
      subdebtors: [],
      events: [{ code: "H05", amount: 350, date: "2026-02-28", voucher_no: "RE-2026-089" }],
    },
  ],
};

const regelverstoßFirst = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Klaus", name1: "Mustermann", name2: "", name3: "" },
        persontype: 1,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterweg 5" },
      },
      subdebtors: [],
      events: [
        { code: "H05", amount: 1000, date: "2026-03-05", voucher_no: "RE-2026-100" },
        { code: "Z01", amount: 1500, date: "2026-03-06" },
      ],
    },
  ],
};

const regelverstoßFixed = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Klaus", name1: "Mustermann", name2: "", name3: "" },
        persontype: 1,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterweg 5" },
      },
      subdebtors: [],
      events: [
        { code: "H05", amount: 1000, date: "2026-03-05", voucher_no: "RE-2026-100" },
        { code: "Z01", amount: 1000, date: "2026-03-06" },
      ],
    },
  ],
};

const schuldnermeinschaftFirst = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        // Naive concatenation of full display names — 45 characters, rejected.
        name: {
          first_name: "",
          name1: "SGMax MüllerUrsula Maria Müller-Brandenburger",
          name2: "",
          name3: "",
        },
        persontype: 0,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterallee 3" },
      },
      subdebtors: [
        {
          name: { first_name: "Max", name1: "Müller", name2: "", name3: "" },
          persontype: 1,
          legalform: "",
          address: { ...ADDR_DE, street: "Musterallee 3" },
        },
        {
          name: { first_name: "Ursula Maria", name1: "Müller-Brandenburger", name2: "", name3: "" },
          persontype: 2,
          legalform: "",
          address: { ...ADDR_DE, street: "Musterallee 3" },
        },
      ],
      events: [{ code: "H02", amount: 800, date: "2026-02-20", voucher_no: "RE-2026-150" }],
    },
  ],
};

const schuldnermeinschaftFixed = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        // Surname-only packing: „SG“ + Müller + Müller-Brandenburger = 28 chars.
        name: { first_name: "", name1: "SGMüllerMüller-Brandenburger", name2: "", name3: "" },
        persontype: 0,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterallee 3" },
      },
      subdebtors: [
        {
          name: { first_name: "Max", name1: "Müller", name2: "", name3: "" },
          persontype: 1,
          legalform: "",
          address: { ...ADDR_DE, street: "Musterallee 3" },
        },
        {
          name: { first_name: "Ursula Maria", name1: "Müller-Brandenburger", name2: "", name3: "" },
          persontype: 2,
          legalform: "",
          address: { ...ADDR_DE, street: "Musterallee 3" },
        },
      ],
      events: [{ code: "H02", amount: 800, date: "2026-02-20", voucher_no: "RE-2026-150" }],
    },
  ],
};

const bestandsfallIff = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: "202618774",
      debtor: null,
      subdebtors: [],
      events: [{ code: "Z01", amount: 250, date: "2026-03-05" }],
    },
  ],
};

const sammellisteIff = {
  iff_version: "1.0",
  cases: [
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Hanne", name1: "Muster", name2: "", name3: "" },
        persontype: 2,
        legalform: "",
        address: { ...ADDR_DE, street: "Musterstrasse 10" },
      },
      subdebtors: [],
      events: [{ code: "H05", amount: 600, date: "2026-03-01", voucher_no: "RE-2026-201" }],
    },
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Klaus", name1: "Mustermann", name2: "", name3: "" },
        persontype: 1,
        legalform: "",
        address: { ...ADDR_DE, street: "Beispielweg 4" },
      },
      subdebtors: [],
      events: [{ code: "H05", amount: 450, date: "2026-03-02", voucher_no: "RE-2026-202" }],
    },
    {
      clientno: "4711",
      existing_case_number: null,
      debtor: {
        name: { first_name: "Petra", name1: "Musterfrau", name2: "", name3: "" },
        persontype: 2,
        legalform: "",
        address: { ...ADDR_DE, street: "Demoplatz 7" },
      },
      subdebtors: [],
      events: [{ code: "H05", amount: 720, date: "2026-03-03", voucher_no: "RE-2026-203" }],
    },
  ],
};

const toolUse = { stopReason: "toolUse" as const };

/** fauxToolCall requires JsonObject; demo payloads are hand-written literals. */
const call = (name: string, args: object): ReturnType<typeof fauxToolCall> =>
  fauxToolCall(name, args as unknown as JsonObject);

export function buildDemoScripts(): Record<string, DemoScript> {
  const scripts: Record<string, DemoScript> = {
    "rechnung-eml": {
      key: "rechnung-eml",
      responses: [
        fauxAssistantMessage([call("search_text", { query: "RE-2026-041" })], toolUse),
        fauxAssistantMessage(
          [call("read_document", { doc_id: "doc-0000.0001", section: "page-0001" })],
          toolUse,
        ),
        fauxAssistantMessage([call("submit_iff", rechnungIff)], toolUse),
        fauxAssistantMessage(
          "Fall für Mandant 4711 angelegt: Debitor Max Mustermann, Hauptforderung 1.200,00 EUR (H05, Dienstleistungsvertrag) aus Rechnung RE-2026-041 vom 01.03.2026.",
          { stopReason: "stop" },
        ),
      ],
      askUserReplies: [],
    },
    "scan-anfrage": {
      key: "scan-anfrage",
      responses: [
        fauxAssistantMessage([call("list_documents", {})], toolUse),
        fauxAssistantMessage([call("ocr_status", { doc_id: "doc-0000" })], toolUse),
        fauxAssistantMessage(
          [
            call("ask_user", {
              question:
                "Das Dokument liegt nur als Scan ohne Textebene vor und OCR ist auf dieser Instanz nicht verfügbar. Bitte nennen Sie mir Debitor, Anschrift, Belegnummer und offenen Betrag.",
            }),
          ],
          toolUse,
        ),
        fauxAssistantMessage([call("submit_iff", scanIff)], toolUse),
        fauxAssistantMessage(
          "Fall laut Ihren Angaben erstellt: Erika Musterfrau, Hauptforderung 350,00 EUR (Beleg RE-2026-089). Bitte prüfen Sie die Angaben besonders sorgfältig, da sie nicht aus dem Dokument belegt sind.",
          { stopReason: "stop" },
        ),
      ],
      askUserReplies: [
        "Debtor: Erika Musterfrau, Musterweg 2, 12345 Musterstadt. Belegnummer RE-2026-089, offener Betrag 350,00 EUR, Dienstleistungsvertrag vom 28.02.2026.",
      ],
    },
    regelverstoß: {
      key: "regelverstoß",
      responses: [
        fauxAssistantMessage([call("search_text", { query: "RE-2026-100" })], toolUse),
        fauxAssistantMessage([call("submit_iff", regelverstoßFirst)], toolUse),
        fauxAssistantMessage([call("submit_iff", regelverstoßFixed)], toolUse),
        fauxAssistantMessage(
          "Erster Entwurf wurde von der Regelprüfung abgelehnt (Zahlung überstieg die Forderung). Korrigiert: Hauptforderung 1.000,00 EUR, Zahlung 1.000,00 EUR — Fall für Klaus Mustermann angelegt.",
          { stopReason: "stop" },
        ),
      ],
      askUserReplies: [],
    },
    schuldnermeinschaft: {
      key: "schuldnermeinschaft",
      responses: [
        fauxAssistantMessage(
          [call("read_document", { doc_id: "doc-0000", section: "page-0001" })],
          toolUse,
        ),
        fauxAssistantMessage([call("submit_iff", schuldnermeinschaftFirst)], toolUse),
        fauxAssistantMessage([call("submit_iff", schuldnermeinschaftFixed)], toolUse),
        fauxAssistantMessage(
          "Schuldnermeinschaft angelegt: kompositer Debtor „SGMüllerMüller-Brandenburger“ mit den beiden echten Personen als Subdebitoren; Hauptforderung 800,00 EUR (H02, Kaufvertrag).",
          { stopReason: "stop" },
        ),
      ],
      askUserReplies: [],
    },
    bestandsfall: {
      key: "bestandsfall",
      responses: [
        fauxAssistantMessage([call("search_text", { query: "202618774" })], toolUse),
        fauxAssistantMessage([call("submit_iff", bestandsfallIff)], toolUse),
        fauxAssistantMessage(
          "Bestandsfall erkannt: Zahlung 250,00 EUR wurde dem bestehenden Aktenzeichen 202618774 (Mandant 4711) zugeordnet — ohne neue Schuldner-Objekte.",
          { stopReason: "stop" },
        ),
      ],
      askUserReplies: [],
    },
    "sammelliste-xlsx": {
      key: "sammelliste-xlsx",
      responses: [
        fauxAssistantMessage([call("list_sheets", { doc_id: "doc-0000" })], toolUse),
        fauxAssistantMessage(
          [call("read_document", { doc_id: "doc-0000", section: "sheet-1" })],
          toolUse,
        ),
        fauxAssistantMessage([call("submit_iff", sammellisteIff)], toolUse),
        fauxAssistantMessage(
          "Drei Fälle aus der Sammelliste erstellt: Hanne Muster (600,00 EUR), Klaus Mustermann (450,00 EUR) und Petra Musterfrau (720,00 EUR), jeweils H05 mit Belegnummer.",
          { stopReason: "stop" },
        ),
      ],
      askUserReplies: [],
    },
  };
  return scripts;
}
