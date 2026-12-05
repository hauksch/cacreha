import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createModels, fauxProvider, type Model } from "@earendil-works/pi-ai";
import type { DemoAwareExecutor } from "../run-service.ts";

/**
 * Offline, deterministic executor for demo mode: a faux LLM whose responses
 * are set per run from the item's demo script (`prepareResponses`). Token
 * streaming (~45 tokens/s) makes runs read live; nothing leaves the machine.
 */
export class DemoExecutor implements DemoAwareExecutor {
  readonly faux: ReturnType<typeof fauxProvider>;
  readonly #models: ReturnType<typeof createModels>;
  readonly #streamFn: StreamFn;

  constructor() {
    this.faux = fauxProvider({ models: [{ id: "demo-agent" }], tokensPerSecond: 45 });
    this.#models = createModels();
    this.#models.setProvider(this.faux.provider);
    this.#streamFn = this.#models.streamSimple.bind(this.#models) as unknown as StreamFn;
  }

  model(): Model<any> {
    return this.faux.getModel() as Model<any>;
  }

  streamFn(): StreamFn {
    return this.#streamFn;
  }

  thinkingLevel(): "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" {
    return "medium";
  }

  prepareResponses(responses: Parameters<typeof this.faux.setResponses>[0]): void {
    this.faux.setResponses(responses);
  }
}

export function createDemoExecutor(): DemoExecutor {
  return new DemoExecutor();
}
