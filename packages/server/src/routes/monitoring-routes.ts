import type { FastifyInstance } from "fastify";
import type { RouteContext } from "./helpers.ts";

/** PII-free monitoring aggregates. */
export function registerMonitoringRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { services, guards } = ctx;

  app.get(
    "/api/v1/monitoring/usage",
    { preHandler: guards.requireUser("teamleader") },
    async () => {
      const rows = (await services.db.all(
        `SELECT model, experiment_id, variant_key, status, usage_json, turns
         FROM agent_runs WHERE status != 'running' LIMIT 2000`,
      )) as Array<{
        model: string;
        experiment_id: string | null;
        variant_key: string | null;
        status: string;
        usage_json: string;
        turns: number;
      }>;
      // Usage is parsed in JS (portable across drivers — no json_extract).
      const usageOf = (row: {
        usage_json: string;
      }): { input: number; output: number; cost: number } => {
        try {
          const usage = JSON.parse(row.usage_json) as {
            input?: number;
            output?: number;
            costTotal?: number;
          };
          return { input: usage.input ?? 0, output: usage.output ?? 0, cost: usage.costTotal ?? 0 };
        } catch {
          return { input: 0, output: 0, cost: 0 };
        }
      };
      const aggregate = { runs: rows.length, input: 0, output: 0, cost: 0, turns: 0 };
      const byVariant = new Map<
        string,
        { runs: number; input: number; output: number; cost: number }
      >();
      for (const row of rows) {
        const usage = usageOf(row);
        aggregate.input += usage.input;
        aggregate.output += usage.output;
        aggregate.cost += usage.cost;
        aggregate.turns += Number(row.turns ?? 0);
        const key = `${String(row.experiment_id ?? "-")}:${String(row.variant_key ?? "-")}`;
        const bucket = byVariant.get(key) ?? { runs: 0, input: 0, output: 0, cost: 0 };
        bucket.runs++;
        bucket.input += usage.input;
        bucket.output += usage.output;
        bucket.cost += usage.cost;
        byVariant.set(key, bucket);
      }
      return { aggregate, by_variant: Object.fromEntries(byVariant) };
    },
  );

  app.get(
    "/api/v1/monitoring/tools",
    { preHandler: guards.requireUser("teamleader") },
    async () => {
      return services.db.all(
        "SELECT tool, COUNT(*) as calls, AVG(duration_ms) as avg_ms, SUM(is_error) as errors FROM tool_calls GROUP BY tool ORDER BY calls DESC",
      );
    },
  );

  app.get(
    "/api/v1/monitoring/violations",
    { preHandler: guards.requireUser("teamleader") },
    async () => {
      const rows = (await services.db.all(
        "SELECT rule_json FROM iff_submissions WHERE accepted = 0 LIMIT 2000",
      )) as Array<{ rule_json: string }>;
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
