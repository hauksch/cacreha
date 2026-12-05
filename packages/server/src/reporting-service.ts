import type { Db } from "./db.ts";

/**
 * Reporting layer over the PII-free run records. All aggregation happens in
 * TypeScript over modest row counts (single-node deployment), which keeps the
 * SQL simple and the metrics easy to audit.
 */

export interface VariantReport {
  key: string;
  runs: number;
  accepted: number;
  acceptanceRate: number;
  avgTurns: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  avgCost: number;
  avgDurationMs: number;
  avgRejections: number;
  runsWithRejection: number;
  askUserRuns: number;
  totalQuestions: number;
  itemAwaitingSignoff: number;
  itemReadyForExport: number;
  itemExported: number;
  tools: Array<{ tool: string; calls: number; avgMs: number; errors: number }>;
  violations: Record<string, number>;
}

export interface ExperimentReport {
  experimentId: string;
  experimentName: string;
  status: string;
  controlKey: string;
  variants: VariantReport[];
  comparison: {
    metric: "acceptanceRate";
    controlRate: number;
    treatmentKey: string;
    treatmentRate: number;
    delta: number;
    z: number;
    pValue: number;
    significant: boolean;
    leader: string | null;
    note: string;
  } | null;
}

export interface OverviewReport {
  days: number;
  totals: { runs: number; input: number; output: number; cost: number; acceptedRate: number };
  daily: Array<{
    date: string;
    runs: number;
    input: number;
    output: number;
    cost: number;
    accepted: number;
  }>;
  byModel: Array<{
    model: string;
    runs: number;
    input: number;
    output: number;
    cost: number;
    acceptedRate: number;
  }>;
}

interface RunRow {
  id: string;
  work_item_id: string;
  variant_key: string | null;
  model: string;
  status: string;
  started_at: string;
  finished_at: string | null;
  usage_json: string;
  turns: number;
  item_status: string | null;
}

function usageOf(row: RunRow): { input: number; output: number; cost: number } {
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
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** Two-proportion z-test; normal-approximation p-value (two-sided). */
function twoProportionZTest(
  c1: number,
  n1: number,
  c2: number,
  n2: number,
): { z: number; p: number } {
  if (n1 === 0 || n2 === 0) return { z: 0, p: 1 };
  const p1 = c1 / n1;
  const p2 = c2 / n2;
  const pooled = (c1 + c2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (se === 0) return { z: 0, p: 1 };
  const z = (p2 - p1) / se;
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  return { z, p };
}

function normalCdf(x: number): number {
  // Abramowitz/Stegun 7.1.26 based erf approximation, sufficient for reporting.
  const t = 1 / (1 + 0.3275911 * x);
  const erf =
    1 -
    (0.254829592 * t -
      0.284496736 * t * t +
      1.421413741 * t ** 3 -
      1.453152027 * t ** 4 +
      1.061405429 * t ** 5) *
      Math.exp(-x * x);
  return 0.5 * (1 + erf);
}

export class ReportingService {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  #runRows(where: string, params: string[]): RunRow[] {
    return this.#db.sqlite
      .prepare(
        `SELECT r.id, r.work_item_id, r.variant_key, r.model, r.status, r.started_at, r.finished_at, r.usage_json, r.turns,
                w.status AS item_status
         FROM agent_runs r LEFT JOIN work_items w ON w.id = r.work_item_id
         ${where}
         ORDER BY r.started_at`,
      )
      .all(...params) as unknown as RunRow[];
  }

  #variantReport(
    rows: RunRow[],
    key: string,
    askCounts: Map<string, number>,
    rejectionCounts: Map<string, number>,
    violationsByRun: Map<string, Record<string, number>>,
    toolStats: Map<string, Map<string, { calls: number; ms: number; errors: number }>>,
  ): VariantReport {
    const runs = rows.filter((r) => (r.variant_key ?? "-") === key);
    const accepted = runs.filter((r) => r.status === "accepted").length;
    const usages = runs.map(usageOf);
    const durations = runs
      .filter((r) => r.finished_at !== null)
      .map((r) => new Date(r.finished_at!).getTime() - new Date(r.started_at).getTime());
    const rejections = runs.map((r) => rejectionCounts.get(r.id) ?? 0);
    const askUserRuns = runs.filter((r) => (askCounts.get(r.id) ?? 0) > 0).length;
    const totalQuestions = runs.reduce((sum, r) => sum + (askCounts.get(r.id) ?? 0), 0);

    const tools = [...(toolStats.get(key)?.entries() ?? [])]
      .map(([tool, s]) => ({
        tool,
        calls: s.calls,
        avgMs: s.calls > 0 ? s.ms / s.calls : 0,
        errors: s.errors,
      }))
      .sort((a, b) => b.calls - a.calls);

    const violations: Record<string, number> = {};
    for (const run of runs) {
      for (const [rule, count] of Object.entries(violationsByRun.get(run.id) ?? {})) {
        violations[rule] = (violations[rule] ?? 0) + count;
      }
    }

    const outcome = (status: string) => runs.filter((r) => r.item_status === status).length;

    return {
      key,
      runs: runs.length,
      accepted,
      acceptanceRate: runs.length > 0 ? accepted / runs.length : 0,
      avgTurns: mean(runs.map((r) => r.turns)),
      avgInputTokens: mean(usages.map((u) => u.input)),
      avgOutputTokens: mean(usages.map((u) => u.output)),
      avgCost: mean(usages.map((u) => u.cost)),
      avgDurationMs: mean(durations),
      avgRejections: mean(rejections),
      runsWithRejection: runs.filter((r) => (rejectionCounts.get(r.id) ?? 0) > 0).length,
      askUserRuns,
      totalQuestions,
      itemAwaitingSignoff: outcome("awaiting_signoff"),
      itemReadyForExport: outcome("ready_for_export"),
      itemExported: outcome("exported"),
      tools,
      violations,
    };
  }

  experimentReport(experimentId: string): ExperimentReport | undefined {
    const experimentRow = this.#db.sqlite
      .prepare("SELECT definition_json FROM experiments WHERE id = ?")
      .get(experimentId) as { definition_json: string } | undefined;
    if (!experimentRow) return undefined;
    const definition = JSON.parse(experimentRow.definition_json) as {
      name?: string;
      status?: string;
      variants?: Array<{ key: string }>;
    };

    const rows = this.#runRows("WHERE r.experiment_id = ? AND r.status != 'running'", [
      experimentId,
    ]);

    const askCounts = new Map<string, number>();
    for (const row of this.#db.sqlite
      .prepare(
        "SELECT run_id, COUNT(*) AS n FROM messages WHERE kind = 'question' AND run_id IS NOT NULL GROUP BY run_id",
      )
      .all() as Array<{ run_id: string; n: number }>) {
      askCounts.set(row.run_id, row.n);
    }

    const rejectionCounts = new Map<string, number>();
    const violationsByRun = new Map<string, Record<string, number>>();
    const submissions = this.#db.sqlite
      .prepare(
        "SELECT run_id, rule_json, accepted FROM iff_submissions WHERE accepted = 0 AND run_id IS NOT NULL",
      )
      .all() as Array<{ run_id: string; rule_json: string }>;
    for (const sub of submissions) {
      rejectionCounts.set(sub.run_id, (rejectionCounts.get(sub.run_id) ?? 0) + 1);
      try {
        const parsed = JSON.parse(sub.rule_json) as { violations?: Array<{ rule_id: string }> };
        const perRun = violationsByRun.get(sub.run_id) ?? {};
        for (const violation of parsed.violations ?? []) {
          perRun[violation.rule_id] = (perRun[violation.rule_id] ?? 0) + 1;
        }
        violationsByRun.set(sub.run_id, perRun);
      } catch {
        /* malformed rule_json — skip */
      }
    }

    const toolStats = new Map<string, Map<string, { calls: number; ms: number; errors: number }>>();
    const toolRows = this.#db.sqlite
      .prepare(
        `SELECT r.variant_key AS vk, t.tool, COUNT(*) AS calls, AVG(t.duration_ms) AS avg_ms, SUM(t.is_error) AS errors
         FROM tool_calls t JOIN agent_runs r ON r.id = t.run_id
         WHERE r.experiment_id = ? GROUP BY r.variant_key, t.tool`,
      )
      .all(experimentId) as Array<{
      vk: string | null;
      tool: string;
      calls: number;
      avg_ms: number | null;
      errors: number | null;
    }>;
    for (const row of toolRows) {
      const key = row.vk ?? "-";
      const map = toolStats.get(key) ?? new Map();
      map.set(row.tool, {
        calls: row.calls,
        ms: (row.avg_ms ?? 0) * row.calls,
        errors: row.errors ?? 0,
      });
      toolStats.set(key, map);
    }

    const variantKeys = (definition.variants ?? []).map((v) => v.key);
    const presentKeys = [...new Set(rows.map((r) => r.variant_key ?? "-"))];
    const allKeys = [...new Set([...variantKeys, ...presentKeys])];
    const variants = allKeys.map((key) =>
      this.#variantReport(rows, key, askCounts, rejectionCounts, violationsByRun, toolStats),
    );

    const controlKey = variantKeys[0] ?? allKeys[0] ?? "-";
    const control = variants.find((v) => v.key === controlKey);
    const treatment = variants.find((v) => v.key !== controlKey && v.runs > 0);
    let comparison: ExperimentReport["comparison"] = null;
    if (control && treatment && control.runs > 0 && treatment.runs > 0) {
      const { z, p } = twoProportionZTest(
        control.accepted,
        control.runs,
        treatment.accepted,
        treatment.runs,
      );
      const significant = p < 0.05;
      const delta = treatment.acceptanceRate - control.acceptanceRate;
      const leader = significant ? (delta > 0 ? treatment.key : control.key) : null;
      const note = significant
        ? `„${leader}“ ist bei der Akzeptanzrate signifikant besser (p ≈ ${p.toFixed(4)}).`
        : `Kein signifikanter Unterschied in der Akzeptanzrate (p ≈ ${p.toFixed(4)} — mehr Runs für Aussagen).`;
      comparison = {
        metric: "acceptanceRate",
        controlRate: control.acceptanceRate,
        treatmentKey: treatment.key,
        treatmentRate: treatment.acceptanceRate,
        delta,
        z,
        pValue: p,
        significant,
        leader,
        note,
      };
    }

    return {
      experimentId,
      experimentName: definition.name ?? experimentId,
      status: definition.status ?? "unknown",
      controlKey,
      variants,
      comparison,
    };
  }

  overview(days: number): OverviewReport {
    const since = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    const rows = this.#runRows("WHERE r.status != 'running' AND r.started_at >= ?", [since]);

    const daily = new Map<
      string,
      { runs: number; input: number; output: number; cost: number; accepted: number }
    >();
    const byModel = new Map<
      string,
      { runs: number; input: number; output: number; cost: number; accepted: number }
    >();
    let input = 0;
    let output = 0;
    let cost = 0;
    let accepted = 0;

    for (const row of rows) {
      const usage = usageOf(row);
      const date = row.started_at.slice(0, 10);
      for (const bucket of [
        daily.get(date) ?? { runs: 0, input: 0, output: 0, cost: 0, accepted: 0 },
        byModel.get(row.model) ?? { runs: 0, input: 0, output: 0, cost: 0, accepted: 0 },
      ]) {
        bucket.runs++;
        bucket.input += usage.input;
        bucket.output += usage.output;
        bucket.cost += usage.cost;
        if (row.status === "accepted") bucket.accepted++;
      }
      const dayBucket = daily.get(date) ?? { runs: 0, input: 0, output: 0, cost: 0, accepted: 0 };
      const modelBucket = byModel.get(row.model) ?? {
        runs: 0,
        input: 0,
        output: 0,
        cost: 0,
        accepted: 0,
      };
      Object.assign(dayBucket, {
        runs: dayBucket.runs + 1,
        input: dayBucket.input + usage.input,
        output: dayBucket.output + usage.output,
        cost: dayBucket.cost + usage.cost,
        accepted: dayBucket.accepted + (row.status === "accepted" ? 1 : 0),
      });
      Object.assign(modelBucket, {
        runs: modelBucket.runs + 1,
        input: modelBucket.input + usage.input,
        output: modelBucket.output + usage.output,
        cost: modelBucket.cost + usage.cost,
        accepted: modelBucket.accepted + (row.status === "accepted" ? 1 : 0),
      });
      daily.set(date, dayBucket);
      byModel.set(row.model, modelBucket);
      input += usage.input;
      output += usage.output;
      cost += usage.cost;
      if (row.status === "accepted") accepted++;
    }

    const toModelRow = ([model, b]: [
      string,
      { runs: number; input: number; output: number; cost: number; accepted: number },
    ]) => ({
      model,
      ...b,
      acceptedRate: b.runs > 0 ? b.accepted / b.runs : 0,
    });

    return {
      days,
      totals: {
        runs: rows.length,
        input,
        output,
        cost,
        acceptedRate: rows.length > 0 ? accepted / rows.length : 0,
      },
      daily: [...daily.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, b]) => ({ date, ...b })),
      byModel: [...byModel.entries()].sort(([a], [b]) => a.localeCompare(b)).map(toModelRow),
    };
  }
}
