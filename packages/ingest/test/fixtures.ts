import { PDFDocument, StandardFonts } from "pdf-lib";

/** Minimal valid PDF with a text layer; optionally with an embedded file (ZUGFeRD-style). */
export async function makePdf(
  lines: string[],
  opts: { attach?: Array<{ name: string; data: Buffer; contentType?: string }> } = {},
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  let y = 800;
  for (const line of lines) {
    page.drawText(line, { x: 50, y, size: 12, font });
    y -= 20;
  }
  for (const att of opts.attach ?? []) {
    await doc.attach(att.data, att.name, {
      mimeType: att.contentType ?? "application/xml",
      description: "embedded file",
    });
  }
  return Buffer.from(await doc.save());
}

export interface AttachmentSpec {
  filename: string;
  contentType: string;
  data: Buffer;
}

/** Hand-built RFC 5322 multipart/mixed e-mail, deterministic bytes. */
export function makeEml(opts: {
  subject: string;
  from?: string;
  to?: string;
  body: string;
  attachments?: AttachmentSpec[];
}): Buffer {
  const boundary = "cch-boundary-4711";
  const lines: string[] = [
    `From: ${opts.from ?? "Anke Beispiel <anke@example.de>"}`,
    `To: ${opts.to ?? "claims@example.com"}`,
    `Subject: ${opts.subject}`,
    `Date: Wed, 01 Jul 2026 09:14:22 +0200`,
    `Message-ID: <cch-fixture-1@example.de>`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset=utf-8`,
    ``,
    opts.body,
    ``,
  ];
  for (const att of opts.attachments ?? []) {
    lines.push(`--${boundary}`);
    lines.push(`Content-Type: ${att.contentType}; name="${att.filename}"`);
    lines.push(`Content-Disposition: attachment; filename="${att.filename}"`);
    lines.push(`Content-Transfer-Encoding: base64`);
    lines.push(``);
    lines.push(att.data.toString("base64"));
    lines.push(``);
  }
  lines.push(`--${boundary}--`);
  return Buffer.from(lines.join("\r\n"), "utf8");
}

/** Nested mail: a message/rfc822 attachment (forwarded mail). */
export function makeNestedEml(inner: Buffer): Buffer {
  return makeEml({
    subject: "Fwd: weitergeleitet",
    body: "Bitte prüfen.",
    attachments: [{ filename: "forwarded.eml", contentType: "message/rfc822", data: inner }],
  });
}

export async function makeXlsx(sheets: Array<{ name: string; rows: string[][] }>): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const ws = workbook.addWorksheet(sheet.name);
    for (const row of sheet.rows) ws.addRow(row);
  }
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

export const SAMPLE_CSV_SEMICOLON = Buffer.from(
  [
    "Belegnr;Datum;Betrag",
    "RE-2026-001;01.03.2026;1200,00",
    "RE-2026-002;15.03.2026;89,90",
    "",
  ].join("\n"),
  "utf8",
);

export const SAMPLE_XML = Buffer.from(
  `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:cch:example">
  <Header>
    <InvoiceNumber>RE-2026-041</InvoiceNumber>
    <Amount currency="EUR">1200.00</Amount>
  </Header>
  <Lines>
    <Line pos="1"><Text>Hosting 03/2026</Text><Price>1200.00</Price></Line>
  </Lines>
</Invoice>`,
  "utf8",
);

export const SAMPLE_JSON = Buffer.from(
  JSON.stringify(
    {
      case: { clientno: "4711", debtor: { name: "Max Mustermann", persontype: 1 } },
      events: [
        { code: "H05", amount: 1200 },
        { code: "K01", amount: 19.35 },
      ],
    },
    null,
    2,
  ),
  "utf8",
);
