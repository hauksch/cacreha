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
    this.#migrateApiKeys();
  }

  /** Pre-004 databases stored API keys in plaintext: hash and clear them. */
  #migrateApiKeys(): void {
    const legacy = this.#db.sqlite
      .prepare("SELECT id, api_key FROM users WHERE api_key IS NOT NULL AND api_key_hash IS NULL")
      .all() as Array<{ id: string; api_key: string }>;
    for (const row of legacy) {
      this.#db.sqlite
        .prepare("UPDATE users SET api_key_hash = ?, api_key = NULL WHERE id = ?")
        .run(hashApiKey(row.api_key), row.id);
    }
  }

  createUser(name: string, role: Role, password?: string): User {
    const userId = id("usr");
    const apiKey = role === "system" ? hashApiKey(`cch_${randomBytes(24).toString("hex")}`) : null;
    this.#db.sqlite
      .prepare(
        "INSERT INTO users (id, name, role, password_hash, api_key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        userId,
        name,
        role,
        password ? hashPassword(password) : null,
        apiKey,
        new Date().toISOString(),
      );
    return { id: userId, name, role };
  }

  countUsers(): number {
    return Number(this.#db.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()?.n ?? 0);
  }

  authenticatePassword(name: string, password: string): { user: User; sessionId: string } | null {
    const row = this.#db.sqlite
      .prepare(
        "SELECT id, name, role, password_hash, disabled FROM users WHERE name = ? AND password_hash IS NOT NULL",
      )
      .get(name) as
      | { id: string; name: string; role: Role; password_hash: string; disabled: number }
      | undefined;
    if (!row || row.disabled) return null;
    if (!verifyPassword(password, row.password_hash)) return null;
    const sessionId = id("ses");
    const now = Date.now();
    this.#db.sqlite
      .prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(
        sessionId,
        row.id,
        new Date(now).toISOString(),
        new Date(now + SESSION_TTL_MS).toISOString(),
      );
    return { user: { id: row.id, name: row.name, role: row.role }, sessionId };
  }

  /** Session cookie or Bearer API key → user, else null. */
  authenticateRequest(
    cookieSessionId: string | undefined,
    authorizationHeader: string | undefined,
  ): User | null {
    if (authorizationHeader?.startsWith("Bearer ")) {
      const key = authorizationHeader.slice(7).trim();
      const row = this.#db.sqlite
        .prepare(
          "SELECT id, name, role, disabled FROM users WHERE api_key_hash = ? AND role = 'system'",
        )
        .get(hashApiKey(key)) as
        | { id: string; name: string; role: Role; disabled: number }
        | undefined;
      if (row && !row.disabled) return { id: row.id, name: row.name, role: "system" };
      return null;
    }
    if (!cookieSessionId) return null;
    const row = this.#db.sqlite
      .prepare(
        `SELECT u.id, u.name, u.role, u.disabled, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
      )
      .get(cookieSessionId) as
      | { id: string; name: string; role: Role; disabled: number; expires_at: string }
      | undefined;
    if (!row || row.disabled) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      this.#db.sqlite.prepare("DELETE FROM sessions WHERE id = ?").run(cookieSessionId);
      return null;
    }
    return { id: row.id, name: row.name, role: row.role };
  }

  destroySession(sessionId: string): void {
    this.#db.sqlite.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
  }

  listUsers(): User[] {
    return (
      this.#db.sqlite
        .prepare("SELECT id, name, role FROM users WHERE disabled = 0")
        .all() as Array<{ id: string; name: string; role: Role }>
    ).map((r) => ({ id: r.id, name: r.name, role: r.role }));
  }

  userById(userId: string): User | undefined {
    const row = this.#db.sqlite
      .prepare("SELECT id, name, role FROM users WHERE id = ?")
      .get(userId) as { id: string; name: string; role: Role } | undefined;
    return row ? { id: row.id, name: row.name, role: row.role } : undefined;
  }

  listUsersDetailed(): Array<{
    id: string;
    name: string;
    role: Role;
    disabled: boolean;
    hasPassword: boolean;
    hasApiKey: boolean;
    created_at: string;
  }> {
    return (
      this.#db.sqlite
        .prepare(
          "SELECT id, name, role, disabled, password_hash IS NOT NULL AS has_password, api_key_hash IS NOT NULL AS has_api_key, created_at FROM users ORDER BY created_at, name",
        )
        .all() as Array<{
        id: string;
        name: string;
        role: Role;
        disabled: number;
        has_password: number;
        has_api_key: number;
        created_at: string;
      }>
    ).map((r) => ({
      id: r.id,
      name: r.name,
      role: r.role,
      disabled: r.disabled === 1,
      hasPassword: r.has_password === 1,
      hasApiKey: r.has_api_key === 1,
      created_at: r.created_at,
    }));
  }

  /** Role change, password reset, disable/enable. Unset fields stay as they are. */
  updateUser(
    userId: string,
    patch: { role?: Role; password?: string; disabled?: boolean },
  ): User | undefined {
    const existing = this.#db.sqlite
      .prepare("SELECT id, name, role FROM users WHERE id = ?")
      .get(userId) as { id: string; name: string; role: Role } | undefined;
    if (!existing) return undefined;
    if (patch.role !== undefined) {
      this.#db.sqlite.prepare("UPDATE users SET role = ? WHERE id = ?").run(patch.role, userId);
    }
    if (patch.password !== undefined && patch.password !== "") {
      this.#db.sqlite
        .prepare("UPDATE users SET password_hash = ? WHERE id = ?")
        .run(hashPassword(patch.password), userId);
    }
    if (patch.disabled !== undefined) {
      this.#db.sqlite
        .prepare("UPDATE users SET disabled = ? WHERE id = ?")
        .run(patch.disabled ? 1 : 0, userId);
      if (patch.disabled)
        this.#db.sqlite.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    }
    return { id: existing.id, name: existing.name, role: patch.role ?? existing.role };
  }

  /** New API key for a system user; returns the plaintext key (shown once). */
  rotateApiKey(userId: string): string | undefined {
    const user = this.#db.sqlite.prepare("SELECT role FROM users WHERE id = ?").get(userId) as
      | { role: Role }
      | undefined;
    if (!user || user.role !== "system") return undefined;
    const key = `cch_${randomBytes(24).toString("hex")}`;
    this.#db.sqlite
      .prepare("UPDATE users SET api_key_hash = ?, api_key = NULL WHERE id = ?")
      .run(hashApiKey(key), userId);
    return key;
  }

  /** Housekeeping: drop sessions whose TTL ran out (called by the sweeper). */
  purgeExpiredSessions(): number {
    const result = this.#db.sqlite
      .prepare("DELETE FROM sessions WHERE expires_at < ?")
      .run(new Date().toISOString());
    return Number(result.changes);
  }
}

export function roleAtLeast(role: Role, minimum: "clerk" | "teamleader" | "admin"): boolean {
  const order: Role[] = ["system", "clerk", "teamleader", "admin"];
  return order.indexOf(role) >= order.indexOf(minimum === "admin" ? "admin" : minimum);
}
