import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../src/auth.ts";
import { applyBootstrap, isFreshDatabase, readBootstrapFile } from "../src/bootstrap.ts";
import { ClientService } from "../src/client-service.ts";
import { ConfigService } from "../src/config-service.ts";
import { Db } from "../src/db.ts";
import { ItemService } from "../src/item-service.ts";
import type { AppServices } from "../src/services.ts";
import { FileStore } from "../src/storage.ts";

describe("bootstrap", () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = path.join(
      tmpdir(),
      `cch-bootstrap-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(dataDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function freshServices() {
    const db = new Db(dataDir);
    await db.ready();
    const store = new FileStore(dataDir, db);
    const configService = new ConfigService(db);
    const auth = new AuthService(db);
    const items = new ItemService(db, store);
    const clients = new ClientService(db);
    return { db, services: { auth, clients, configService, items } as unknown as AppServices };
  }

  it("detects a fresh database and stops being fresh after use", async () => {
    const db = new Db(dataDir);
    await db.ready();
    // Must run before ConfigService construction — its constructor seeds the
    // event_codes row into the config table.
    expect(await isFreshDatabase(db)).toBe(true);
    const configService = new ConfigService(db);
    await configService.init();
    expect(await isFreshDatabase(db)).toBe(false);
    const auth = new AuthService(db);
    await auth.createUser("admin", "admin", "geheim-1234");
    expect(await isFreshDatabase(db)).toBe(false);
    void configService;
    await db.close();
  });

  it("readBootstrapFile parses and validates", () => {
    const good = path.join(dataDir, "good.json");
    writeFileSync(
      good,
      JSON.stringify({
        admin: { password: "geheim-1234" },
        transcription: { apiStyle: "openai", model: "m" },
        extraction: { ocr: true, ai: true },
        retentionDays: 30,
        numberHints: { casePattern: "^\\d{10}$" },
      }),
    );
    const data = readBootstrapFile(good);
    expect(data.admin?.password).toBe("geheim-1234");
    expect(data.transcription?.model).toBe("m");

    const badJson = path.join(dataDir, "broken.json");
    writeFileSync(badJson, "{ nicht json");
    expect(() => readBootstrapFile(badJson)).toThrow(/gültiges JSON/);

    const noUser = path.join(dataDir, "nouser.json");
    writeFileSync(noUser, JSON.stringify({ retentionDays: 7 }));
    expect(() => readBootstrapFile(noUser)).toThrow(/Weder admin noch users/);

    const badStyle = path.join(dataDir, "style.json");
    writeFileSync(
      badStyle,
      JSON.stringify({ admin: { password: "geheim-1234" }, transcription: { apiStyle: "grpc" } }),
    );
    expect(() => readBootstrapFile(badStyle)).toThrow(/anthropic oder openai/);

    const badRegex = path.join(dataDir, "regex.json");
    writeFileSync(
      badRegex,
      JSON.stringify({ admin: { password: "geheim-1234" }, numberHints: { casePattern: "([" } }),
    );
    expect(() => readBootstrapFile(badRegex)).toThrow(/gültiger regulärer Ausdruck/);
  });

  it("applyBootstrap populates users, clients and settings on a fresh deployment", async () => {
    const { db, services } = await freshServices();
    const applied = await applyBootstrap(services, {
      admin: { name: "admin", password: "geheim-1234" },
      users: [{ name: "anna", role: "clerk", password: "anna-pass-1" }],
      clients: [{ clientno: "4711", name: "Muster GmbH" }],
      transcription: { apiStyle: "anthropic", model: "vision-prod", apiKeyEnv: "VISION_KEY" },
      extraction: { ocr: false, ai: true },
      retentionDays: 21,
    });

    expect(applied.length).toBeGreaterThan(3);
    // Admin + additional user can log in with their bootstrap passwords.
    expect(await services.auth.authenticatePassword("admin", "geheim-1234")).not.toBeNull();
    expect((await services.auth.authenticatePassword("anna", "anna-pass-1"))?.user.role).toBe(
      "clerk",
    );
    expect((await services.clients.list()).some((c) => c.clientno === "4711")).toBe(true);
    const transcription = await services.configService.getTranscription();
    expect(transcription.apiStyle).toBe("anthropic");
    expect(transcription.model).toBe("vision-prod");
    expect(transcription.apiKeyEnv).toBe("VISION_KEY");
    expect(await services.configService.getExtraction()).toEqual({ ocr: false, ai: true });
    expect(await services.configService.getRetentionDays(14)).toBe(21);
    const audit = await db.sqlite
      .prepare("SELECT action FROM audit_log WHERE action = 'bootstrap.apply'")
      .all();
    expect(audit.length).toBe(1);
    db.close();
  });
});
