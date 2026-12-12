import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.ts";

export type Role = "admin" | "teamleader" | "clerk" | "system";

export interface User {
  id: string;
  name: string;
  role: Role;
}

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

/** API keys are high-entropy, so a plain SHA-256 lookup is safe — and the
    plaintext is never persisted (rotateApiKey returns it exactly once). */
function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

function id(prefix: string): string {
  return `${prefix}_${randomBytes(12).toString("hex")}`;
}

export class AuthService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  /** Post-construction init: re-hash legacy plaintext API keys. */
  async init(): Promise<void> {
    const legacy = (await this.#db.all(
      "SELECT id, api_key FROM users WHERE api_key IS NOT NULL AND api_key_hash IS NULL",
    )) as Array<{ id: string; api_key: string }>;
    for (const row of legacy) {
      await this.#db.run("UPDATE users SET api_key_hash = ?, api_key = NULL WHERE id = ?", [
        hashApiKey(row.api_key),
        row.id,
      ]);
    }
  }

  async createUser(name: string, role: Role, password?: string): Promise<User> {
    const userId = id("usr");
    const apiKey = role === "system" ? hashApiKey(`cch_${randomBytes(24).toString("hex")}`) : null;
    await this.#db.run(
      "INSERT INTO users (id, name, role, password_hash, api_key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [
        userId,
        name,
        role,
        password ? hashPassword(password) : null,
        apiKey,
        new Date().toISOString(),
      ],
    );
    return { id: userId, name, role };
  }

  async countUsers(): Promise<number> {
    const row = await this.#db.get("SELECT COUNT(*) AS n FROM users");
    return Number((row as { n?: number } | undefined)?.n ?? 0);
  }

  async authenticatePassword(
    name: string,
    password: string,
  ): Promise<{ user: User; sessionId: string } | null> {
    const row = (await this.#db.get(
      "SELECT id, name, role, password_hash, disabled FROM users WHERE name = ? AND password_hash IS NOT NULL",
      [name],
    )) as
      | { id: string; name: string; role: Role; password_hash: string; disabled: number }
      | undefined;
    if (!row || row.disabled) return null;
    if (!verifyPassword(password, row.password_hash)) return null;
    const sessionId = id("ses");
    const now = Date.now();
    await this.#db.run(
      "INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
      [
        sessionId,
        row.id,
        new Date(now).toISOString(),
        new Date(now + SESSION_TTL_MS).toISOString(),
      ],
    );
    return { user: { id: row.id, name: row.name, role: row.role }, sessionId };
  }

  /** Session cookie or Bearer API key → user, else null. */
  async authenticateRequest(
    cookieSessionId: string | undefined,
    authorizationHeader: string | undefined,
  ): Promise<User | null> {
    if (authorizationHeader?.startsWith("Bearer ")) {
      const key = authorizationHeader.slice(7).trim();
      const row = (await this.#db.get(
        "SELECT id, name, role, disabled FROM users WHERE api_key_hash = ? AND role = 'system'",
        [hashApiKey(key)],
      )) as { id: string; name: string; role: Role; disabled: number } | undefined;
      if (row && !row.disabled) return { id: row.id, name: row.name, role: "system" };
      return null;
    }
    if (!cookieSessionId) return null;
    const row = (await this.#db.get(
      `SELECT u.id, u.name, u.role, u.disabled, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
      [cookieSessionId],
    )) as
      | { id: string; name: string; role: Role; disabled: number; expires_at: string }
      | undefined;
    if (!row || row.disabled) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      await this.#db.run("DELETE FROM sessions WHERE id = ?", [cookieSessionId]);
      return null;
    }
    return { id: row.id, name: row.name, role: row.role };
  }

  async destroySession(sessionId: string): Promise<void> {
    await this.#db.run("DELETE FROM sessions WHERE id = ?", [sessionId]);
  }

  async listUsers(): Promise<User[]> {
    const rows = (await this.#db.all(
      "SELECT id, name, role FROM users WHERE disabled = 0",
    )) as Array<{ id: string; name: string; role: Role }>;
    return rows.map((r) => ({ id: r.id, name: r.name, role: r.role }));
  }

  async userById(userId: string): Promise<User | undefined> {
    const row = (await this.#db.get("SELECT id, name, role FROM users WHERE id = ?", [userId])) as
      | { id: string; name: string; role: Role }
      | undefined;
    return row ? { id: row.id, name: row.name, role: row.role } : undefined;
  }

  async listUsersDetailed(): Promise<
    Array<{
      id: string;
      name: string;
      role: Role;
      disabled: boolean;
      hasPassword: boolean;
      hasApiKey: boolean;
      created_at: string;
    }>
  > {
    const rows = (await this.#db.all(
      "SELECT id, name, role, disabled, CASE WHEN password_hash IS NOT NULL THEN 1 ELSE 0 END AS has_password, CASE WHEN api_key_hash IS NOT NULL THEN 1 ELSE 0 END AS has_api_key, created_at FROM users ORDER BY created_at, name",
    )) as Array<{
      id: string;
      name: string;
      role: Role;
      disabled: number;
      has_password: number;
      has_api_key: number;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      disabled: r.disabled === 1,
      hasPassword: r.has_password === 1,
      hasApiKey: r.has_api_key === 1,
      created_at: r.created_at,
    }));
  }

  async updateUser(
    userId: string,
    patch: { role?: Role; password?: string; disabled?: boolean },
  ): Promise<User | undefined> {
    const existing = (await this.#db.get("SELECT id, name, role FROM users WHERE id = ?", [
      userId,
    ])) as { id: string; name: string; role: Role } | undefined;
    if (!existing) return undefined;
    if (patch.role !== undefined) {
      await this.#db.run("UPDATE users SET role = ? WHERE id = ?", [patch.role, userId]);
    }
    if (patch.password !== undefined && patch.password !== "") {
      await this.#db.run("UPDATE users SET password_hash = ? WHERE id = ?", [
        hashPassword(patch.password),
        userId,
      ]);
    }
    if (patch.disabled !== undefined) {
      await this.#db.run("UPDATE users SET disabled = ? WHERE id = ?", [
        patch.disabled ? 1 : 0,
        userId,
      ]);
      if (patch.disabled) await this.#db.run("DELETE FROM sessions WHERE user_id = ?", [userId]);
    }
    return { id: existing.id, name: existing.name, role: patch.role ?? existing.role };
  }

  /** New API key for a system user; returns the plaintext key (shown once). */
  async rotateApiKey(userId: string): Promise<string | undefined> {
    const user = (await this.#db.get("SELECT role FROM users WHERE id = ?", [userId])) as
      | { role: Role }
      | undefined;
    if (!user || user.role !== "system") return undefined;
    const key = `cch_${randomBytes(24).toString("hex")}`;
    await this.#db.run("UPDATE users SET api_key_hash = ?, api_key = NULL WHERE id = ?", [
      hashApiKey(key),
      userId,
    ]);
    return key;
  }

  /** Housekeeping: drop sessions whose TTL ran out (called by the sweeper). */
  async purgeExpiredSessions(): Promise<number> {
    const result = await this.#db.run("DELETE FROM sessions WHERE expires_at < ?", [
      new Date().toISOString(),
    ]);
    return result.changes;
  }
}

export function roleAtLeast(role: Role, minimum: "clerk" | "teamleader" | "admin"): boolean {
  const order: Role[] = ["system", "clerk", "teamleader", "admin"];
  return order.indexOf(role) >= order.indexOf(minimum);
}
