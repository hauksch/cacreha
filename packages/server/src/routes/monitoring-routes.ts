import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** PII-free monitoring aggregates. */
export function registerMonitoringRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  app.get(
    "/api/v1/monitoring/usage",
    { preHandler: guards.requireUser("teamleader") },
    async () => {
      const rows = services.db.sqlite
        .prepare(
          `SELECT model, experiment_id, variant_key, status,
                json_extract(usage_json, '$.input') as input,
                json_extract(usage_json, '$.output') as output,
                json_extract(usage_json, '$.costTotal') as cost,
                turns
         FROM agent_runs WHERE status != 'running' LIMIT 2000`,
        )
        .all() as Array<Record<string, unknown>>;
      const aggregate = { runs: rows.length, input: 0, output: 0, cost: 0, turns: 0 };
      const byVariant = new Map<
        string,
        { runs: number; input: number; output: number; cost: number }
      >();
      for (const row of rows) {
        aggregate.input += Number(row.input ?? 0);
        aggregate.output += Number(row.output ?? 0);
        aggregate.cost += Number(row.cost ?? 0);
        aggregate.turns += Number(row.turns ?? 0);
        const key = `${String(row.experiment_id ?? "-")}:${String(row.variant_key ?? "-")}`;
        const bucket = byVariant.get(key) ?? { runs: 0, input: 0, output: 0, cost: 0 };
        bucket.runs++;
        bucket.input += Number(row.input ?? 0);
        bucket.output += Number(row.output ?? 0);
        bucket.cost += Number(row.cost ?? 0);
        byVariant.set(key, bucket);
      }
      return { aggregate, by_variant: Object.fromEntries(byVariant) };
    },
  );

  app.get(
    "/api/v1/monitoring/tools",
    { preHandler: guards.requireUser("teamleader") },
    async () => {
      return services.db.sqlite
        .prepare(
          "SELECT tool, COUNT(*) as calls, AVG(duration_ms) as avg_ms, SUM(is_error) as errors FROM tool_calls GROUP BY tool ORDER BY calls DESC",
        )
        .all();
    },
  );

  app.get(
    "/api/v1/monitoring/violations",
    { preHandler: guards.requireUser("teamleader") },
    async () => {
      const rows = services.db.sqlite
        .prepare("SELECT rule_json FROM iff_submissions WHERE accepted = 0 LIMIT 2000")
        .all() as Array<{ rule_json: string }>;
      const counts = new Map<string, number>();
      for (const row of rows) {
        const parsed = JSON.parse(row.rule_json) as { violations?: Array<{ rule_id: string }> };
        for (const violation of parsed.violations ?? []) {
          counts.set(violation.rule_id, (counts.get(violation.rule_id) ?? 0) + 1);
        }
      }
      return Object.fromEntries(counts);
    },
  );
}
