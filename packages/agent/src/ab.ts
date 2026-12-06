import { createHash } from "node:crypto";

export interface ExperimentVariant {
  key: string;
  weight: number;
  /** Patch applied to the system prompt for this variant (override = full replacement). */
  promptPatch?: { prepend?: string; append?: string; override?: string };
  /** Tool names withheld from the agent for this variant. */
  disabledTools?: string[];
  model?: string;
  thinkingLevel?: string;
}

export interface ExperimentDefinition {
  id: string;
  name: string;
  status: "active" | "paused" | "done";
  /** Attachment types this experiment targets; empty/omitted = all. */
  match?: { attachmentTypes?: string[] };
  /** Share of matching runs included (0..1). */
  trafficSplit: number;
  variants: ExperimentVariant[];
}

/**
 * Deterministic assignment: `hash(experiment_id + run_seed)` picks a variant
 * by weight, so replays and audits stay stable across restarts.
 */
export function assignVariant(
  experiment: ExperimentDefinition,
  runSeed: string,
): ExperimentVariant {
  const total = experiment.variants.reduce((sum, v) => sum + Math.max(0, v.weight), 0);
  if (total <= 0) return experiment.variants[0]!;
  const digest = createHash("sha256").update(`${experiment.id}:${runSeed}`).digest();
  const point = (digest.readUInt32BE(0) / 0xffffffff) * total;
  let cursor = 0;
  for (const variant of experiment.variants) {
    cursor += Math.max(0, variant.weight);
    if (point < cursor) return variant;
  }
  return experiment.variants[experiment.variants.length - 1]!;
}

export function experimentMatches(
  experiment: ExperimentDefinition,
  attachmentTypes: string[],
): boolean {
  if (experiment.status !== "active") return false;
  const wanted = experiment.match?.attachmentTypes;
  if (!wanted || wanted.length === 0) return true;
  return attachmentTypes.some((t) => wanted.includes(t));
}

/** Resolve the variant for a run across all active experiments (first match wins, documented). */
export function resolveVariant(
  experiments: ExperimentDefinition[],
  runSeed: string,
  attachmentTypes: string[],
): { experiment: ExperimentDefinition; variant: ExperimentVariant } | undefined {
  for (const experiment of experiments) {
    if (!experimentMatches(experiment, attachmentTypes)) continue;
    if (hashUnit(experiment.id + runSeed) >= experiment.trafficSplit) continue;
    return { experiment, variant: assignVariant(experiment, runSeed) };
  }
  return undefined;
}

function hashUnit(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  return digest.readUInt32BE(0) / 0xffffffff;
}
