import type { StreamFn } from "@earendil-works/pi-agent-core";
import { createModels, fauxProvider, type Model } from "@earendil-works/pi-ai";
import type { DemoAwareExecutor, DemoScriptEntry, RunExecutor } from "../run-service.ts";

/**
 * Offline, deterministic executor for demo mode. Every `prepareDemoRun` call
 * creates an ISOLATED faux provider + model registry for that run: concurrent
 * scripted runs never share response queues, so bulk-started items each play
 * their own script. Token streaming (~45 tokens/s) makes runs read live;
 * nothing leaves the machine.
 */
export class DemoExecutor implements DemoAwareExecutor {
  prepareDemoRun(script: DemoScriptEntry): RunExecutor {
    const faux = fauxProvider({ models: [{ id: "demo-agent" }], tokensPerSecond: 45 });
    const models = createModels();
    models.setProvider(faux.provider);
    faux.setResponses(script.responses as Parameters<typeof faux.setResponses>[0]);
    const streamFn = models.streamSimple.bind(models) as unknown as StreamFn;
    return {
      model: () => faux.getModel() as Model<any>,
      streamFn: () => streamFn,
      thinkingLevel: () => "medium",
    };
  }
}

export function createDemoExecutor(): DemoExecutor {
  return new DemoExecutor();
}
