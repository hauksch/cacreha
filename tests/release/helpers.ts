import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const TSX_CLI = path.join(REPO_ROOT, "node_modules", "tsx", "dist", "cli.mjs");

export { REPO_ROOT };

export function makeTempDataDir(label: string): string {
  return mkdtempSync(path.join(tmpdir(), `cch-release-${label}-`));
}

/** Picks a currently free TCP port on localhost. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => (port > 0 ? resolve(port) : reject(new Error("no port"))));
    });
    server.once("error", reject);
  });
}

export interface ServerHandle {
  proc: ChildProcess;
  baseUrl: string;
  port: number;
  dataDir: string;
  /** Collected stdout/stderr lines (for assertions on boot/shutdown output). */
  logs: string[];
  waitHealthy(): Promise<void>;
  stop(signal?: "SIGTERM" | "SIGINT" | "SIGKILL"): Promise<number | null>;
}

/**
 * Boots the production entrypoint (packages/server/src/index.ts) on an
 * isolated temp data dir and free port. Environment is stripped of any
 * CCH_* overrides the outer process may carry.
 */
export function spawnServer(
  label: string,
  opts: { dataDir?: string; extraEnv?: Record<string, string> } = {},
): ServerHandle {
  if (process.env.CCH_DATA_DIR) throw new Error("CCH_DATA_DIR must not be set in release tests");
  const port = -1;
  const logs: string[] = [];
  const dataDir = opts.dataDir ?? makeTempDataDir(label);
  const handle: ServerHandle = {
    proc: null as unknown as ChildProcess,
    baseUrl: "",
    port,
    dataDir,
    logs,
    waitHealthy: async () => {
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        try {
          const res = await fetch(`${handle.baseUrl}/healthz`);
          if (res.ok) return;
        } catch {
          /* not up yet */
        }
        await sleep(250);
      }
      throw new Error(`server on :${handle.port} did not become healthy\n${logs.join("\n")}`);
    },
    stop: (signal = "SIGTERM") =>
      new Promise((resolve) => {
        const proc = handle.proc;
        // Bereits beendet (inkl. Signal-Exit wie SIGKILL — exitCode ist dann
        // null, signalCode trägt das Signal).
        if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
          return resolve(proc?.exitCode ?? null);
        }
        const timer = setTimeout(() => {
          proc.kill("SIGKILL");
        }, 15_000);
        proc.once("exit", (exitCode) => {
          clearTimeout(timer);
          resolve(exitCode);
        });
        proc.kill(signal);
      }),
  };

  const start = (port: number): void => {
    handle.port = port;
    handle.baseUrl = `http://127.0.0.1:${port}`;
    handle.proc = spawn(
      process.execPath,
      [TSX_CLI, path.join(REPO_ROOT, "packages", "server", "src", "index.ts")],
      {
        cwd: REPO_ROOT,
        env: {
          ...process.env,
          CCH_DATA_DIR: dataDir,
          CCH_PORT: String(port),
          CCH_HOST: "127.0.0.1",
          CCH_ADMIN_PASSWORD: "release-admin",
          CCH_LOG_LEVEL: "warn",
          CCH_WEB_DIST: "",
          ...opts.extraEnv,
        },
      },
    );
    handle.proc.stdout?.on("data", (chunk: Buffer) => logs.push(...chunk.toString().split("\n")));
    handle.proc.stderr?.on("data", (chunk: Buffer) => logs.push(...chunk.toString().split("\n")));
  };

  // Wrapper so restart() can re-spawn on the same port/dataDir.
  const full: ServerHandle & { restart(): Promise<void>; startWith(port: number): void } =
    Object.assign(handle, {
      startWith: start,
      restart: async () => {
        start(handle.port);
        await handle.waitHealthy();
      },
    });
  return full;
}

/** Boots a server, waits for health, runs body, always stops the process. */
export async function withServer(
  label: string,
  opts: { dataDir?: string; extraEnv?: Record<string, string> } = {},
  body: (server: ServerHandle & { startWith(port: number): void }) => Promise<void>,
): Promise<void> {
  const server = spawnServer(label, opts);
  try {
    const port = await freePort();
    server.startWith(port);
    await server.waitHealthy();
    await body(server);
  } finally {
    await server.stop();
  }
}

export async function adminLogin(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cch-request": "1" },
    body: JSON.stringify({ name: "admin", password: "release-admin" }),
  });
  if (!res.ok) throw new Error(`admin login failed: ${res.status}`);
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(/cch_session=[^;]+/);
  if (!match) throw new Error("no session cookie returned");
  return match[0];
}

export function authed(cookie: string): Record<string, string> {
  return { cookie, "x-cch-request": "1" };
}

export async function createItem(
  baseUrl: string,
  cookie: string,
  files: Array<{ filename: string; data: Buffer }> = [],
): Promise<{ id: string; status: string }> {
  const res = await fetch(`${baseUrl}/api/v1/items`, {
    method: "POST",
    headers: { ...authed(cookie), "content-type": "application/json" },
    body: JSON.stringify({
      title: files.length > 0 ? "" : "Release-Check Vorgang",
      files: files.map((f) => ({ filename: f.filename, data_base64: f.data.toString("base64") })),
    }),
  });
  if (res.status !== 201) throw new Error(`item creation failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as { id: string; status: string };
}

/** Reads the tsx CLI path so tests fail loudly when the runner is missing. */
export function assertTsxAvailable(): void {
  readFileSync(TSX_CLI);
}
