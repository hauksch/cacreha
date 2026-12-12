import { Pool } from "pg";

/**
 * Per-suite test database for the postgres driver run (CCH_TEST_DATABASE_URL
 * set, e.g. by scripts/dev-postgres.sh or the CI service container): each
 * suite file gets its OWN database so parallel vitest files never collide on
 * unique constraints (users.name, clients.clientno …). Returns `undefined`
 * when the env is unset — callers then fall back to the sqlite default.
 */
export async function ensurePgTestDatabase(
  name: string,
  opts: { recreate?: boolean } = {},
): Promise<string | undefined> {
  const base = process.env.CCH_TEST_DATABASE_URL;
  if (!base) return undefined;
  const adminUrl = base.replace(/\/[^/?]+(\?|$)/, "/postgres$1");
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  try {
    if (opts.recreate) {
      // The previous suite's pool may hold connections for a moment — retry
      // the drop instead of silently running against stale data.
      let dropped = false;
      let lastError: unknown;
      for (let attempt = 0; attempt < 10 && !dropped; attempt++) {
        try {
          await admin.query(`DROP DATABASE IF EXISTS ${name}`);
          dropped = true;
        } catch (error) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
      if (!dropped) {
        throw new Error(
          `Test-Datenbank ${name} konnte nicht gelöscht werden (hängende Verbindungen?): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
        );
      }
    }
    try {
      await admin.query(`CREATE DATABASE ${name}`);
    } catch {
      // 42P04 duplicate database — fine, the suite starts from prior state.
    }
  } finally {
    await admin.end();
  }
  return base.replace(/\/[^/?]+(\?|$)/, `/${name}$1`);
}

/** Spread into a suite config: enables the postgres driver when the helper resolved a URL. */
export function pgDriverFields(databaseUrl: string | undefined): {
  dbDriver?: "postgres";
  databaseUrl?: string;
} {
  return databaseUrl ? { dbDriver: "postgres", databaseUrl } : {};
}
