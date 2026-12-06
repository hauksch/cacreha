import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { adminLogin, assertTsxAvailable, authed, createItem, withServer } from "./helpers.ts";

describe("release: production boot smoke", () => {
  it("boots the production entrypoint: healthz, login, intake, list", async () => {
    assertTsxAvailable();
    await withServer("boot", {}, async (server) => {
      const health = await fetch(`${server.baseUrl}/healthz`);
      expect(health.status).toBe(200);
      const body = (await health.json()) as { status: string; version: string };
      expect(body.status).toBe("ok");

      const cookie = await adminLogin(server.baseUrl);
      const item = await createItem(server.baseUrl, cookie, [
        { filename: "rechnung.txt", data: Buffer.from("Rechnung RE-2026-001 100 EUR") },
      ]);
      expect(item.status).toBe("preparsed");

      const list = await fetch(`${server.baseUrl}/api/v1/items`, { headers: authed(cookie) });
      const items = (await list.json()) as Array<{ id: string }>;
      expect(items.some((i) => i.id === item.id)).toBe(true);
    });
  });

  it("shuts down gracefully on SIGTERM (exit 0 within grace)", async () => {
    await withServer("sigterm", {}, async (server) => {
      await createItem(server.baseUrl, await adminLogin(server.baseUrl));
      const exitCode = await server.stop("SIGTERM");
      expect(exitCode).toBe(0);
      expect(server.logs.join("\n")).toContain("fahre herunter");
      // The database survived the clean shutdown.
      expect(
        existsSync(path.join(server.dataDir, "cch.sqlite")) ||
          existsSync(path.join(server.dataDir, "cch.sqlite-wal")),
      ).toBe(true);
    });
  });

  it("recovers from a crash: stuck running items are marked failed on next boot", async () => {
    const crashDataDir = mkdtempSync(path.join(tmpdir(), "cch-release-crash-"));
    await withServer("crash-a", { dataDir: crashDataDir }, async (server) => {
      const cookie = await adminLogin(server.baseUrl);
      await createItem(server.baseUrl, cookie);
      // Simulate crash leftovers before the hard kill.
      const db = new DatabaseSync(path.join(crashDataDir, "cch.sqlite"));
      db.exec("UPDATE work_items SET status = 'running'");
      db.close();
      server.proc.kill("SIGKILL");
      await new Promise<void>((resolve) => server.proc.once("exit", () => resolve()));
    });

    // Restart on the SAME data dir: crash recovery marks the stuck item
    // failed so it is startable again.
    await withServer("crash-b", { dataDir: crashDataDir }, async (server) => {
      const cookie = await adminLogin(server.baseUrl);
      const res = await fetch(`${server.baseUrl}/api/v1/items`, { headers: authed(cookie) });
      const items = (await res.json()) as Array<{ id: string; status: string }>;
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((i) => i.status !== "running")).toBe(true);
      expect(items.every((i) => i.status !== "queued")).toBe(true);
    });
  });
});
