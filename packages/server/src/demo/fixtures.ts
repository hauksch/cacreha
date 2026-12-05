import { PDFDocument, StandardFonts } from "pdf-lib";

/** Demo sample files — obviously fake names, fixed facts, deterministic shapes. */

async function makePdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  let y = 800;
  for (const line of lines) {
    page.drawText(line, { x: 50, y, size: 12, font });
    y -= 20;
  }
  return Buffer.from(await doc.save());
}

function makeEml(
  subject: string,
  body: string,
  attachments: Array<{ filename: string; data: Buffer; contentType: string }> = [],
): Buffer {
  const boundary = "demo-boundary-4711";
  const parts = [
    "From: Max Mustermann <max@mustermann.example>",
    "To: inkasso@kanlei.example",
    `Subject: ${subject}`,
    "Date: Wed, 04 Mar 2026 09:00:00 +0100",
    "Message-ID: <demo-1@mustermann.example>",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    body,
    "",
  ];
  for (const att of attachments) {
    parts.push(
      `--${boundary}`,
      `Content-Type: ${att.contentType}; name="${att.filename}"`,
      `Content-Disposition: attachment; filename="${att.filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      att.data.toString("base64"),
      "",
    );
  }
  parts.push(`--${boundary}--`);
  return Buffer.from(parts.join("\r\n"), "utf8");
}

export interface DemoFixture {
  filename: string;
  data: Buffer;
}

async function invoicePdf(): Promise<Buffer> {
  return makePdf([
    "Mandant 4711 - Muster Inkasso GmbH",
    "Rechnung RE-2026-041",
    "Rechnungsdatum: 01.03.2026",
    "",
    "Rechnungsempfaenger:",
    "Max Mustermann",
    "Musterweg 1",
    "12345 Musterstadt",
    "",
    "Position: Hosting-Paket 03/2026 (Dienstleistungsvertrag)",
    "Betrag: 1.200,00 EUR",
    "",
    "Bitte ueberweisen Sie den Betrag bis zum 15.03.2026.",
  ]);
}

async function schuldnerLetter(): Promise<Buffer> {
  return makePdf([
    "Mahnung - Mandant 4711",
    "",
    "Max Mueller und Ursula Maria Mueller-Brandenburger",
    "Musterallee 3, 12345 Musterstadt",
    "",
    "offene Forderung aus Kaufvertrag (H02): 800,00 EUR",
    "Belegnummer: RE-2026-150",
    "Rechnungsdatum: 20.02.2026",
    "",
    "Die Gesamtschuldner haften als Gesamtschuldner.",
  ]);
}

/** Renders the demo scan: a real "scanned" letter Tesseract can read. */
async function renderScanPng(): Promise<Buffer> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(1240, 1754); // A4 at ~150 dpi
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#111111";
  ctx.font = "30px sans-serif";
  const lines = [
    "Anfrage",
    "",
    "Erika Musterfrau",
    "Musterweg 2",
    "12345 Musterstadt",
    "",
    "Belegnummer: RE-2026-089",
    "Datum: 28.02.2026",
    "",
    "Sehr geehrte Damen und Herren,",
    "hiermit weise ich auf die offene Forderung",
    "aus dem Dienstleistungsvertrag in Hoehe von",
    "350,00 EUR hin.",
  ];
  let y = 120;
  for (const line of lines) {
    ctx.fillText(line, 100, y);
    y += 44;
  }
  return canvas.toBuffer("image/png");
}

let scanPngCache: Buffer | null = null;
export async function scanPng(): Promise<Buffer> {
  if (!scanPngCache) scanPngCache = await renderScanPng();
  return scanPngCache;
}

async function sammellisteXlsx(): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Forderungen");
  sheet.addRow(["Belegnr", "Name", "Vorname", "Strasse", "PLZ", "Ort", "Betrag", "Datum", "Art"]);
  sheet.addRow([
    "RE-2026-201",
    "Muster",
    "Hanne",
    "Musterstrasse 10",
    "12345",
    "Musterstadt",
    600,
    "01.03.2026",
    "Dienstleistungsvertrag",
  ]);
  sheet.addRow([
    "RE-2026-202",
    "Mustermann",
    "Klaus",
    "Beispielweg 4",
    "12345",
    "Musterstadt",
    450,
    "02.03.2026",
    "Dienstleistungsvertrag",
  ]);
  sheet.addRow([
    "RE-2026-203",
    "Musterfrau",
    "Petra",
    "Demoplatz 7",
    "12345",
    "Musterstadt",
    720,
    "03.03.2026",
    "Dienstleistungsvertrag",
  ]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

export interface DemoSourceSet {
  title: string;
  sources: DemoFixture[];
}

/** The six live-run scenario fixtures. */
export async function demoSources(): Promise<Record<string, DemoSourceSet>> {
  const invoice = await invoicePdf();
  const letter = await schuldnerLetter();
  const list = await sammellisteXlsx();

  const scan = await scanPng();
  return {
    "rechnung-eml": {
      title: "Rechnung RE-2026-041 — Mandant 4711",
      sources: [
        {
          filename: "rechnung_mail.eml",
          data: makeEml(
            "Rechnung RE-2026-041 Mandant 4711",
            "Anbei die Rechnung RE-2026-041 über 1.200,00 EUR (Dienstleistungsvertrag).",
            [{ filename: "rechnung.pdf", data: invoice, contentType: "application/pdf" }],
          ),
        },
      ],
    },
    "scan-anfrage": {
      title: "Eingescannte Anfrage — Mandant 4711",
      sources: [{ filename: "scan_anfrage.png", data: scan }],
    },
    regelverstoß: {
      title: "Zahlungseingang RE-2026-100 — Mandant 4711",
      sources: [
        {
          filename: "zahlung.eml",
          data: makeEml(
            "Zahlung 1.000,00 EUR RE-2026-100",
            "Der Debtor Klaus Mustermann (Musterweg 5, 12345 Musterstadt) hat zur Rechnung RE-2026-100 " +
              "über 1.000,00 EUR (Dienstleistungsvertrag, 05.03.2026) einen Zahlungseingang von 1.000,00 EUR geleistet.",
          ),
        },
      ],
    },
    schuldnermeinschaft: {
      title: "Mahnung Gesamtschuldner — Mandant 4711",
      sources: [{ filename: "mahnung.pdf", data: letter }],
    },
    bestandsfall: {
      title: "Zahlung Bestandsfall AZ 202618774",
      sources: [
        {
          filename: "bestandsfall.eml",
          data: makeEml(
            "Zahlungseingang zum Aktenzeichen 202618774",
            "Zum Bestandsfall Aktenzeichen 202618774 (Mandant 4711) ging am 05.03.2026 " +
              "eine Zahlung über 250,00 EUR ein.",
          ),
        },
      ],
    },
    "sammelliste-xlsx": {
      title: "Sammelliste Forderungen März — Mandant 4711",
      sources: [{ filename: "forderungen_maerz.xlsx", data: list }],
    },
  };
}
