import { readFileSync } from "node:fs";
import type { NumberHints } from "@cch/agent";
import type { EventCodeEntry } from "@cch/domain";
import type { Role } from "./auth.ts";
import type { AiSettings, ExtractionSettings, TranscriptionSettings } from "./config-service.ts";
import type { Db } from "./db.ts";
import type { AppServices } from "./services.ts";

/**
 * First-boot bootstrap: a JSON file describing the initial deployment state
 * (admin user, optional users/clients, AI + transcription settings,
 * extraction toggles, retention, number hints, event codes). It is applied
 * ONLY when the database is fresh — afterwards the database is the single
 * source of truth and the file is ignored. The real file contains a plaintext
 * admin password: keep it out of git and protect it like a secret.
 */

export interface BootstrapConfig {
  admin?: { name?: string; password: string };
  users?: Array<{ name: string; role: Role; password?: string }>;
  clients?: Array<{ clientno: string; name: string; settings?: Record<string, unknown> }>;
  ai?: Partial<AiSettings>;
  transcription?: Partial<TranscriptionSettings>;
  extraction?: Partial<ExtractionSettings>;
  retentionDays?: number;
  numberHints?: Partial<NumberHints>;
  eventCodes?: EventCodeEntry[];
}

/** True when nothing has been stored yet: no users, no config rows, no items. */
export async function isFreshDatabase(db: Db): Promise<boolean> {
  const count = async (table: string): Promise<number> => {
    const row = (await db.get(`SELECT COUNT(*) AS n FROM ${table}`)) as { n?: number } | undefined;
    return Number(row?.n ?? 0);
  };
  return (
    (await count("users")) === 0 &&
    (await count("config")) === 0 &&
    (await count("work_items")) === 0
  );
}

/** Parse + validate a bootstrap file. Throws with a line the operator can act on. */
export function readBootstrapFile(path: string): BootstrapConfig {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `Bootstrap-Datei ${path} ist nicht lesbar: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (error) {
    throw new Error(
      `Bootstrap-Datei ${path} ist kein gültiges JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateBootstrap(data, path);
}

function fail(path: string, message: string): never {
  throw new Error(`Bootstrap-Datei ${path}: ${message}`);
}

function validateBootstrap(data: unknown, path: string): BootstrapConfig {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    fail(path, "Inhalt muss ein JSON-Objekt sein.");
  }
  const d = data as Record<string, unknown>;
  const out: BootstrapConfig = {};

  if (d.admin !== undefined) {
    if (typeof d.admin !== "object" || d.admin === null) fail(path, "admin muss ein Objekt sein.");
    const admin = d.admin as Record<string, unknown>;
    if (typeof admin.password !== "string" || admin.password.length < 8) {
      fail(path, "admin.password fehlt oder ist kürzer als 8 Zeichen.");
    }
    out.admin = {
      name: typeof admin.name === "string" && admin.name.trim() ? admin.name.trim() : "admin",
      password: admin.password,
    };
  }
  if (d.users !== undefined) {
    if (!Array.isArray(d.users)) fail(path, "users muss ein Array sein.");
    out.users = d.users.map((u, i) => {
      if (typeof u !== "object" || u === null) fail(path, `users[${i}] muss ein Objekt sein.`);
      const user = u as Record<string, unknown>;
      if (typeof user.name !== "string" || !user.name.trim()) {
        fail(path, `users[${i}].name fehlt.`);
      }
      const role = user.role as Role;
      if (!["admin", "teamleader", "clerk", "system"].includes(role)) {
        fail(path, `users[${i}].role muss admin|teamleader|clerk|system sein.`);
      }
      return {
        name: user.name.trim(),
        role,
        ...(typeof user.password === "string" && user.password ? { password: user.password } : {}),
      };
    });
  }
  if (!out.admin && (!out.users || out.users.length === 0)) {
    fail(path, "Weder admin noch users angegeben — ohne Benutzer wäre keine Anmeldung möglich.");
  }

  if (d.clients !== undefined) {
    if (!Array.isArray(d.clients)) fail(path, "clients muss ein Array sein.");
    out.clients = d.clients.map((c, i) => {
      if (typeof c !== "object" || c === null) fail(path, `clients[${i}] muss ein Objekt sein.`);
      const client = c as Record<string, unknown>;
      if (typeof client.clientno !== "string" || !client.clientno.trim()) {
        fail(path, `clients[${i}].clientno fehlt.`);
      }
      if (typeof client.name !== "string" || !client.name.trim()) {
        fail(path, `clients[${i}].name fehlt.`);
      }
      return {
        clientno: client.clientno.trim(),
        name: client.name.trim(),
        ...(client.settings !== undefined
          ? { settings: client.settings as Record<string, unknown> }
          : {}),
      };
    });
  }

  if (d.ai !== undefined) {
    if (typeof d.ai !== "object" || d.ai === null) fail(path, "ai muss ein Objekt sein.");
    out.ai = d.ai as Partial<AiSettings>;
  }
  if (d.transcription !== undefined) {
    if (typeof d.transcription !== "object" || d.transcription === null) {
      fail(path, "transcription muss ein Objekt sein.");
    }
    const t = d.transcription as Record<string, unknown>;
    if (t.apiStyle !== undefined && !["anthropic", "openai"].includes(t.apiStyle as string)) {
      fail(path, "transcription.apiStyle muss anthropic oder openai sein.");
    }
    out.transcription = d.transcription as Partial<TranscriptionSettings>;
  }
  if (d.extraction !== undefined) {
    if (typeof d.extraction !== "object" || d.extraction === null) {
      fail(path, "extraction muss ein Objekt sein.");
    }
    const e = d.extraction as Record<string, unknown>;
    for (const key of ["ocr", "ai"]) {
      if (e[key] !== undefined && typeof e[key] !== "boolean") {
        fail(path, `extraction.${key} muss true oder false sein.`);
      }
    }
    out.extraction = d.extraction as Partial<ExtractionSettings>;
  }
  if (d.retentionDays !== undefined) {
    if (
      typeof d.retentionDays !== "number" ||
      d.retentionDays < 0 ||
      !Number.isFinite(d.retentionDays)
    ) {
      fail(path, "retentionDays muss eine nicht-negative Zahl sein.");
    }
    out.retentionDays = d.retentionDays;
  }
  if (d.numberHints !== undefined) {
    if (typeof d.numberHints !== "object" || d.numberHints === null) {
      fail(path, "numberHints muss ein Objekt sein.");
    }
    for (const key of ["casePattern", "clientPattern"]) {
      const pattern = (d.numberHints as Record<string, unknown>)[key];
      if (pattern !== undefined) {
        try {
          new RegExp(pattern as string);
        } catch {
          fail(path, `numberHints.${key} ist kein gültiger regulärer Ausdruck.`);
        }
      }
    }
    out.numberHints = d.numberHints as Partial<NumberHints>;
  }
  if (d.eventCodes !== undefined) {
    if (!Array.isArray(d.eventCodes)) fail(path, "eventCodes muss ein Array sein.");
    out.eventCodes = d.eventCodes as EventCodeEntry[];
  }

  return out;
}

/** Applies a validated bootstrap config to a fresh deployment. Logs each part. */
export async function applyBootstrap(
  services: AppServices,
  data: BootstrapConfig,
): Promise<string[]> {
  const applied: string[] = [];

  if (data.admin) {
    await services.auth.createUser(data.admin.name ?? "admin", "admin", data.admin.password);
    applied.push(`admin-Benutzer „${data.admin.name ?? "admin"}“`);
  }
  for (const user of data.users ?? []) {
    await services.auth.createUser(user.name, user.role, user.password);
    applied.push(`Benutzer „${user.name}“ (${user.role})`);
  }
  for (const client of data.clients ?? []) {
    await services.clients.create({
      clientno: client.clientno,
      name: client.name,
      settings: client.settings,
    });
    applied.push(`Mandant „${client.clientno}“`);
  }
  if (data.ai) {
    await services.configService.setAiSettings(data.ai);
    applied.push(
      `KI-Einstellungen (provider=${data.ai.provider ?? "-"}, model=${data.ai.model ?? "-"})`,
    );
  }
  if (data.transcription) {
    const next = await services.configService.setTranscription(data.transcription);
    applied.push(`KI-Transkription (style=${next.apiStyle}, model=${next.model})`);
  }
  if (data.extraction) {
    const next = await services.configService.setExtraction(data.extraction);
    applied.push(`Extraktion (ocr=${next.ocr}, ai=${next.ai})`);
  }
  if (data.retentionDays !== undefined) {
    await services.configService.setRetentionDays(Math.floor(data.retentionDays));
    applied.push(`Aufbewahrung ${Math.floor(data.retentionDays)} Tage`);
  }
  if (data.numberHints) {
    const next = await services.configService.setNumberHints(data.numberHints);
    applied.push(`Nummern-Muster (case=${next.casePattern})`);
  }
  if (data.eventCodes) {
    await services.configService.setEventCodes(data.eventCodes);
    applied.push(`${data.eventCodes.length} Ereigniscodes`);
  }

  await services.items.audit("system", "bootstrap.apply", "", applied.join("; "));
  return applied;
}
