import type { StreamFn } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { RunExecutor } from "../run-service.ts";

export interface ZaiInferenceOptions {
  /** Model id from pi's builtin zai catalog (default: glm-5.3-flash). */
  modelId?: string;
  /** High reasoning by default (per product decision). */
  thinkingLevel?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
}

/**
 * Executor for the z.ai endpoint, reusing pi's builtin zai provider (auth via
 * ZAI_API_KEY env, catalog model glm-5.3-flash with its native base URL).
 * The API key must be provided out of band via the ZAI_API_KEY environment
 * variable (the process sets it from the secrets file at startup — contents
 * are never logged).
 */
export function createZaiInferenceExecutor(options: ZaiInferenceOptions = {}): RunExecutor {
  const modelId = options.modelId ?? "glm-5.3-flash";
  const thinkingLevel = options.thinkingLevel ?? "high";

  const models = builtinModels();
  const model = (): Model<any> => {
    const resolved = models.getModel("zai", modelId);
    if (!resolved) throw new Error(`model „${modelId}“ not found in the zai catalog`);
    return resolved as Model<any>;
  };

  const streamFn: StreamFn = models.streamSimple.bind(models) as unknown as StreamFn;

  return {
    model,
    streamFn: () => streamFn,
    thinkingLevel: () => thinkingLevel,
  };
}
