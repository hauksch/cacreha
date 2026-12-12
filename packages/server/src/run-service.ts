import { randomUUID } from "node:crypto";
import {
  type AgentRunResult,
  argsDigest,
  type ExperimentDefinition,
  type OcrProvider,
  resolveVariant,
  runCaseAgent,
  type TranscribeClient,
} from "@cch/agent";
import { defaultRuleContext, type RuleContext } from "@cch/domain";
import type { AgentEvent, StreamFn } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { createModels } from "@earendil-works/pi-ai";
import type { ConfigService } from "./config-service.ts";
import type { Db } from "./db.ts";
import { formatQuestionContent, type ItemService, type WorkItem } from "./item-service.ts";

export type Broadcaster = (itemId: string, envelope: Record<string, unknown>) => void;

export interface RunExecutor {
  /** Async-capable: the production executor reads settings per call. */
  model(): Model<never> | Model<any> | Promise<Model<never> | Model<any>>;
  streamFn(): StreamFn;
  thinkingLevel():
    | "off"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max"
    | Promise<"off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max">;
}

export interface ResolvedAiSettings {
  provider: string;
  model: string;
  thinkingLevel: string;
  baseUrls: Record<string, string>;
}

/**
 * Production executor: pi-ai registry with settings read per call — changes
 * in the Verwaltung apply to the next run without a restart. Base-URL
 * overrides are applied by returning a shallow-patched model copy.
 */
export function createPiExecutor(
  getSettings: () => Promise<ResolvedAiSettings>,
  envFallback: { provider: string; model: string },
): RunExecutor & {
  resolveModel: (provider: string, modelId: string) => Promise<Model<any> | undefined>;
} {
  const models = createModels();

  const resolveModel = async (
    provider: string,
    modelId: string,
  ): Promise<Model<any> | undefined> => {
    if (!modelId) return undefined;
    const settings = await getSettings();
    const model = models.getModel(provider, modelId);
    if (!model) return undefined;
    const baseUrlOverride = settings.baseUrls[provider];
    if (!baseUrlOverride) return model as Model<any>;
    return { ...(model as Model<any>), baseUrl: baseUrlOverride };
  };

  const model = async (): Promise<Model<any>> => {
    const settings = await getSettings();
    if (!settings.model)
      throw new Error(
        "KI-Modell ist nicht konfiguriert — in der Verwaltung unter „Einstellungen“ setzen (oder CCH_PROVIDER/CCH_MODEL).",
      );
    const resolved = await resolveModel(settings.provider, settings.model);
    if (!resolved) {
      throw new Error(`model „${settings.model}“ not found for provider „${settings.provider}“`);
    }
    return resolved;
  };

  return {
    model,
    resolveModel,
    streamFn: () => models.streamSimple.bind(models) as unknown as StreamFn,
    thinkingLevel: async () =>
      (await getSettings()).thinkingLevel as ReturnType<RunExecutor["thinkingLevel"]>,
  };
}

function uuid(): string {
  return randomUUID().replaceAll("-", "");
}

function now(): string {
  return new Date().toISOString();
}

interface PendingQuestion {
  resolve: (reply: string) => void;
  messageId: string;
  timer?: ReturnType<typeof setTimeout>;
}

/** Structural shape of a scripted demo run; see packages/server/src/demo/. */
export interface DemoScriptEntry {
  responses: unknown[];
  askUserReplies: string[];
}

/**
 * Demo executors must hand out an ISOLATED executor per run: concurrent
 * scripted runs each need their own model/stream state, otherwise scripts
 * bleed across runs.
 */
export interface DemoAwareExecutor {
  prepareDemoRun(script: DemoScriptEntry): RunExecutor;
}

export interface RunServiceOptions {
  /** OCR provider handed to agent runs (in-application Tesseract pool). */
  ocr?: OcrProvider;
  /** AI transcription side-request client (transcribe_document tool). */
  transcription?: TranscribeClient;
  /** Resolve a variant model override against the LLM registry. */
  resolveModel?: (provider: string, modelId: string) => Model<any> | undefined;
  /** Used only for items whose metadata carries a `demo_script` key. */
  demoExecutor?: DemoAwareExecutor;
  demoScripts?: Record<string, DemoScriptEntry>;
  /** ms before a scripted reply answers `ask_user` (0/undefined = presenter only). */
  demoAutoAnswerMs?: number;
  /** Hard cap on simultaneously executing runs (token-budget guard). */
  maxConcurrentRuns?: number;
}

/**
 * Executes agent runs for work items: persists runs/usage/tool calls/messages,
 * bridges `ask_user` to the chat, and keeps item status + WebSocket in sync.
 */
export class RunService {
  readonly #db: Db;
  readonly #items: ItemService;
  readonly #config: ConfigService;
  readonly #broadcaster: Broadcaster;
  readonly #executor: RunExecutor;
  readonly #options: RunServiceOptions;
  readonly #inFlightRuns = new Map<string, Promise<void>>();
  readonly #pendingQuestions = new Map<string, PendingQuestion>();
  readonly #completionWaiters = new Map<string, () => void>();
  /** Run ids currently executing (concurrency cap + graceful shutdown). */
  readonly #activeRuns = new Set<string>();

  constructor(
    db: Db,
    items: ItemService,
    config: ConfigService,
    broadcaster: Broadcaster,
    executor: RunExecutor,
    options: RunServiceOptions = {},
  ) {
    this.#db = db;
    this.#items = items;
    this.#config = config;
    this.#broadcaster = broadcaster;
    this.#executor = executor;
    this.#options = options;
  }

  /** Reply to a pending ask_user question posted into the chat. */
  async answerQuestion(itemId: string, messageId: string, reply: string): Promise<boolean> {
    const pending = [...this.#pendingQuestions.entries()].find(
      ([, p]) => p.messageId === messageId,
    );
    if (!pending) return false;
    const [runId, question] = pending;
    this.#pendingQuestions.delete(runId);
    if (question.timer) clearTimeout(question.timer);
    await this.#items.addMessage(itemId, runId, "user", reply, "answer");
    this.#broadcaster(itemId, {
      type: "user_message",
      item_id: itemId,
      run_id: runId,
      payload: { content: reply },
    });
    question.resolve(reply);
    const run = await this.#db.get("SELECT id FROM agent_runs WHERE id = ?", [runId]);
    if (run) await this.#items.setStatus(itemId, "running");
    return true;
  }

  async listExperiments(): Promise<ExperimentDefinition[]> {
    const rows = (await this.#db.all(
      "SELECT id, definition_json FROM experiments ORDER BY created_at",
    )) as Array<{ definition_json: string }>;
    return rows.map((r) => JSON.parse(r.definition_json) as ExperimentDefinition);
  }

  async setExperiments(experiments: ExperimentDefinition[]): Promise<void> {
    await this.#db.run("DELETE FROM experiments");
    for (const definition of experiments) {
      await this.#db.run(
        "INSERT INTO experiments (id, definition_json, created_at) VALUES (?, ?, ?)",
        [definition.id, JSON.stringify(definition), now()],
      );
    }
  }

  async #demoScriptFor(itemId: string): Promise<DemoScriptEntry | undefined> {
    if (!this.#options.demoScripts || !this.#options.demoExecutor) return undefined;
    const row = (await this.#db.get("SELECT metadata FROM work_items WHERE id = ?", [itemId])) as
      | { metadata: string }
      | undefined;
    if (!row) return undefined;
    const key = (JSON.parse(row.metadata) as { demo_script?: string }).demo_script;
    if (!key) return undefined;
    return this.#options.demoScripts[key];
  }

  /** Run ids currently executing (empty when idle — used at shutdown). */
  activeRunIds(): string[] {
    return [...this.#activeRuns];
  }

  /**
   * Revokes the item's latest signed-off submission (rework path). Returns the
   * submission id, or undefined when nothing is signed off. Broadcast, audit
   * and item-status stay with the caller.
   */
  async revokeSignedOffSubmission(itemId: string): Promise<{ id: string } | undefined> {
    const signedOff = (await this.#db.get(
      "SELECT id FROM iff_submissions WHERE work_item_id = ? AND status = 'signed_off' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      [itemId],
    )) as { id: string } | undefined;
    if (!signedOff) return undefined;
    await this.#db.run(
      "UPDATE iff_submissions SET status = 'accepted', signed_off_at = NULL, signed_off_by = NULL WHERE id = ?",
      [signedOff.id],
    );
    return signedOff;
  }

  async startRun(itemId: string, userId: string | null): Promise<string | { error: string }> {
    const item = await this.#items.getItem(itemId);
    if (!item) return { error: "not found" };
    if (item.status === "running" || item.status === "queued")
      return { error: "a run is already active" };
    if (item.status === "exported")
      return { error: "Vorgang ist bereits exportiert und abgeschlossen" };
    const max = this.#options.maxConcurrentRuns;
    if (max !== undefined && this.#activeRuns.size >= max)
      return { error: `maximale parallele Läufe erreicht (${max}) — bitte kurz warten` };
    const ingest = await this.#items.ingestData(itemId);
    if (!ingest) return { error: "item has no ingest data" };

    let rules: RuleContext;
    try {
      rules = defaultRuleContext(await this.#config.getEventCodes());
    } catch {
      rules = defaultRuleContext();
    }

    const experiments = await this.listExperiments();
    // Seed = item id only: variant assignment is stable per item across
    // restarts and re-runs (auditable), not re-rolled on every attempt.
    const resolved = resolveVariant(experiments, itemId, item.attachment_types);

    // Demo mode: items whose metadata carries a `demo_script` key run against
    // the scripted executor instead of the production LLM.
    const demoScript = await this.#demoScriptFor(itemId);
    const baseExecutor: RunExecutor =
      demoScript && this.#options.demoExecutor
        ? this.#options.demoExecutor.prepareDemoRun(demoScript)
        : this.#executor;

    // Variant overrides: model id resolved against the registry (provider from
    // the current AI settings), thinking level from the variant.
    const ai = await this.#config.getAiSettings();
    let effectiveModel = await baseExecutor.model();
    let effectiveThinking = await baseExecutor.thinkingLevel();
    if (resolved?.variant.model) {
      const override = this.#options.resolveModel?.(ai.provider, resolved.variant.model);
      if (override) effectiveModel = override;
    }
    if (resolved?.variant.thinkingLevel) {
      effectiveThinking = resolved.variant.thinkingLevel as typeof effectiveThinking;
    }
    // Thread the effective model/thinking through as the run's executor.
    const executor: RunExecutor = {
      model: () => effectiveModel,
      streamFn: baseExecutor.streamFn,
      thinkingLevel: () => effectiveThinking,
    };

    const runId = `run_${uuid()}`;
    await this.#db.run(
      `INSERT INTO agent_runs (id, work_item_id, user_id, model, thinking_level, experiment_id, variant_key, status, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'running', ?)`,
      [
        runId,
        itemId,
        userId,
        effectiveModel.id ?? "unknown",
        effectiveThinking,
        resolved?.experiment.id ?? null,
        resolved?.variant.key ?? null,
        now(),
      ],
    );

    // Rework run on an item in review (awaiting sign-off or already signed
    // off): revoke the standing sign-off so the new run can produce a fresh
    // submission, and hand the recent chat to the agent as context — that's
    // how typed feedback reaches the model.
    let itemContext: string | undefined;
    let firstUserMessage: string | undefined;
    if (item.status === "awaiting_signoff" || item.status === "ready_for_export") {
      const signedOff = await this.revokeSignedOffSubmission(itemId);
      if (signedOff) {
        this.#broadcaster(itemId, { type: "signoff_revoked", item_id: itemId });
        await this.#items.audit(
          userId ?? "system",
          "item.signoff-revoke-for-rework",
          itemId,
          signedOff.id,
        );
      }
      itemContext = await this.chatContext(itemId);
      firstUserMessage =
        "Nimm die Rückfragen und Hinweise aus dem Vorgangs-Kontext auf, überarbeite dein IFF entsprechend und reiche es erneut über submit_iff ein.";
    }

    await this.#items.setStatus(itemId, "queued");
    this.#broadcaster(itemId, { type: "run_started", item_id: itemId, run_id: runId });

    // Execute asynchronously; the HTTP call returns immediately. The promise
    // is tracked so tests and shutdown can wait for the write tail to settle.
    const execution = this.#execute(
      runId,
      item,
      ingest,
      rules,
      resolved?.variant.promptPatch,
      executor,
      demoScript,
      resolved?.variant.disabledTools,
      itemContext,
      firstUserMessage,
    ).catch(async (error: unknown) => {
      // The run may fail after callers closed the database (test teardown,
      // shutdown race) — the failure record is best-effort here.
      try {
        await this.#db.run(
          "UPDATE agent_runs SET status = 'failed', finished_at = ?, ended_reason = ? WHERE id = ?",
          [now(), String(error).slice(0, 300), runId],
        );
        await this.#items.setStatus(itemId, "failed");
      } catch {
        /* database already closed */
      }
      const waiter = this.#completionWaiters.get(runId);
      if (waiter) {
        this.#completionWaiters.delete(runId);
        waiter();
      }
      this.#broadcaster(itemId, {
        type: "run_failed",
        item_id: itemId,
        run_id: runId,
        payload: { error: String(error) },
      });
    });
    this.#inFlightRuns.set(runId, execution);
    void execution.finally(() => this.#inFlightRuns.delete(runId));
    return runId;
  }

  /** Resolves when no #execute tail is in flight anymore (teardown helper). */
  async waitForIdle(): Promise<void> {
    await Promise.allSettled([...this.#inFlightRuns.values()]);
  }

  async #execute(
    runId: string,
    item: WorkItem,
    ingest: { bundle: Parameters<typeof runCaseAgent>[0]["bundle"]; metadataSet: string },
    rules: RuleContext,
    promptPatch?: { prepend?: string; append?: string; override?: string },
    executor?: RunExecutor,
    demoScript?: DemoScriptEntry,
    disabledTools?: string[],
    itemContext?: string,
    firstUserMessage?: string,
  ): Promise<void> {
    const runExecutor = executor ?? this.#executor;
    const autoAnswerMs = this.#options.demoAutoAnswerMs ?? 0;
    const itemId = item.id;
    this.#activeRuns.add(runId);
    await this.#items.setStatus(itemId, "running");
    this.#broadcaster(itemId, { type: "run_running", item_id: itemId, run_id: runId });

    const pendingAsk = new Map<string, PendingQuestion>();
    let askReplyIndex = 0;
    // Tool calls are persisted at event time (timestamp + display summary) so
    // the chat can interleave them at their chronological position.
    let toolSeq = 0;
    const onEvent = async (event: AgentEvent): Promise<void> => {
      if (event.type === "tool_execution_start") {
        const { digest, length } = argsDigest(event.args);
        await this.#db.run(
          `INSERT INTO tool_calls (run_id, seq, tool, args_digest, args_length, duration_ms, is_error, tool_call_id, args_summary, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?, ?)`,
          [
            runId,
            toolSeq++,
            event.toolName,
            digest,
            length,
            event.toolCallId,
            describeToolArgs(event.toolName, event.args),
            now(),
          ],
        );
      }
      if (event.type === "tool_execution_end") {
        await this.#db.run(
          "UPDATE tool_calls SET duration_ms = ?, is_error = ? WHERE run_id = ? AND tool_call_id = ?",
          [event.durationMs ?? null, event.isError ? 1 : 0, runId, event.toolCallId],
        );
      }
      if (
        event.type === "message_end" &&
        (event.message as { role?: string }).role === "assistant"
      ) {
        // Persist assistant narration at event time — batch-inserting at run
        // end stamped every text with the finish time and destroyed the
        // chat's chronological order relative to tool calls.
        const text = (event.message as { content?: Array<{ type: string; text?: string }> }).content
          ?.filter((c) => c.type === "text")
          .map((c) => c.text ?? "")
          .join("\n")
          .trim();
        if (text) await this.#items.addMessage(itemId, runId, "assistant", text, "text");
      }
      this.#broadcaster(itemId, {
        type: "agent_event",
        item_id: itemId,
        run_id: runId,
        payload: event as unknown as Record<string, unknown>,
      });
    };

    // Extraction toggles are read per run — Verwaltung changes apply to the
    // next run without a restart. Both on = both tools registered, the model
    // chooses the path per document.
    const extraction = await this.#config.getExtraction();
    const ocr = extraction.ocr ? this.#options.ocr : undefined;
    const transcription = extraction.ai ? this.#options.transcription : undefined;

    let result: AgentRunResult;
    try {
      result = await runCaseAgent({
        workItemId: itemId,
        bundle: ingest.bundle,
        metadataSet: ingest.metadataSet,
        rules,
        model: (await runExecutor.model()) as never,
        streamFn: runExecutor.streamFn(),
        thinkingLevel: await runExecutor.thinkingLevel(),
        systemPromptPatch: promptPatch,
        disabledTools,
        numberHints: await this.#config.getNumberHints(),
        itemContext,
        firstUserMessage,
        ocr,
        transcription,
        callbacks: {
          askUser: async (question, options) => {
            const messageId = await this.#items.addMessage(
              itemId,
              runId,
              "assistant",
              JSON.stringify({ question, options }),
              "question",
            );
            await this.#items.setStatus(itemId, "awaiting_user");
            this.#broadcaster(itemId, {
              type: "question",
              item_id: itemId,
              run_id: runId,
              payload: { message_id: messageId, question, options },
            });
            return new Promise<string>((resolve) => {
              const pending: PendingQuestion = { resolve, messageId };
              if (demoScript) {
                const replyIndex = askReplyIndex++;
                const reply = demoScript.askUserReplies[replyIndex] ?? "Bitte fortfahren.";
                // Auto-answer fallback: the presenter answering first wins.
                const timer = setTimeout(
                  () => {
                    void this.answerQuestion(itemId, messageId, reply);
                  },
                  autoAnswerMs > 0 ? autoAnswerMs : 600_000,
                );
                timer.unref?.();
                pending.timer = timer;
              }
              this.#pendingQuestions.set(runId, pending);
              pendingAsk.set(runId, pending);
            });
          },
          onSubmission: async (iff, ruleResult, accepted) => {
            const submissionId = `sub_${uuid()}`;
            await this.#db.run(
              `INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                submissionId,
                itemId,
                runId,
                JSON.stringify(iff),
                JSON.stringify(ruleResult),
                accepted ? 1 : 0,
                accepted ? "accepted" : "rejected",
                now(),
              ],
            );
            if (accepted) await this.#items.setStatus(itemId, "awaiting_signoff");
            this.#broadcaster(itemId, {
              type: "submission",
              item_id: itemId,
              run_id: runId,
              payload: {
                id: submissionId,
                accepted,
                violations: ruleResult.violations,
                warnings: ruleResult.warnings,
              },
            });
          },
        },
        onEvent,
      });
    } finally {
      this.#activeRuns.delete(runId);
      for (const [, p] of pendingAsk) {
        if (p.timer) clearTimeout(p.timer);
        p.resolve("(run ended while awaiting reply)");
      }
      pendingAsk.clear();
    }

    // Persist the run outcome, tool-call records and assistant narration.
    // ended_reason stays in a kept-forever column — bound it so provider
    // errors cannot smuggle document content into a permanent record.
    await this.#db.run(
      "UPDATE agent_runs SET status = ?, finished_at = ?, usage_json = ?, turns = ?, ended_reason = ? WHERE id = ?",
      [
        result.status === "accepted" ? "accepted" : result.status,
        now(),
        JSON.stringify(result.usage),
        result.turns,
        result.endedReason?.slice(0, 300) ?? null,
        runId,
      ],
    );
    const finalItem = await this.#items.getItem(itemId);
    if (
      result.status !== "accepted" &&
      !["awaiting_user", "awaiting_signoff"].includes(finalItem?.status ?? "")
    ) {
      await this.#items.setStatus(itemId, result.status === "failed" ? "failed" : "awaiting_user");
    }
    this.#broadcaster(itemId, {
      type: "run_finished",
      item_id: itemId,
      run_id: runId,
      payload: { status: result.status, usage: result.usage },
    });
    const waiter = this.#completionWaiters.get(runId);
    if (waiter) {
      this.#completionWaiters.delete(runId);
      waiter();
    }
  }

  /** Resolves when the given run finishes (accepted/awaiting_user/failed). */
  async runCompletion(runId: string): Promise<void> {
    const run = await this.runById(runId);
    if (run && run.status !== "running") return;
    await new Promise<void>((resolve) => this.#completionWaiters.set(runId, resolve));
  }

  async runById(runId: string): Promise<
    | {
        id: string;
        work_item_id: string;
        status: string;
        usage_json: string;
        turns: number;
        ended_reason: string | null;
      }
    | undefined
  > {
    return (await this.#db.get(
      "SELECT id, work_item_id, status, usage_json, turns, ended_reason FROM agent_runs WHERE id = ?",
      [runId],
    )) as
      | {
          id: string;
          work_item_id: string;
          status: string;
          usage_json: string;
          turns: number;
          ended_reason: string | null;
        }
      | undefined;
  }

  /** Recent chat tail as agent context for rework runs (PII bleibt im Vorgang). */
  async chatContext(itemId: string, maxMessages = 12): Promise<string> {
    const rows = (await this.#db.all(
      "SELECT role, kind, content, created_at FROM messages WHERE work_item_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?",
      [itemId, maxMessages],
    )) as Array<{
      role: string;
      kind: string;
      content: string;
      created_at: string;
    }>;
    if (rows.length === 0) return "";
    const lines = rows
      .reverse()
      .map((m) => {
        const text = m.kind === "question" ? formatQuestionContent(m.content) : m.content;
        const who = m.kind === "answer" || m.role === "user" ? "Benutzer" : "Agent";
        return `[${who}] ${text}`;
      })
      .join("\n");
    return `Letzte Chat-Nachrichten (älteste zuerst):
${lines}`;
  }

  async toolCallsFor(runId: string): Promise<
    Array<{
      tool: string;
      args_digest: string;
      duration_ms: number | null;
      is_error: number;
      tool_call_id: string | null;
      args_summary: string | null;
      created_at: string | null;
    }>
  > {
    return (await this.#db.all(
      "SELECT tool, args_digest, duration_ms, is_error, tool_call_id, args_summary, created_at FROM tool_calls WHERE run_id = ? ORDER BY seq",
      [runId],
    )) as Array<{
      tool: string;
      args_digest: string;
      duration_ms: number | null;
      is_error: number;
      tool_call_id: string | null;
      args_summary: string | null;
      created_at: string | null;
    }>;
  }
}

/**
 * Compact German display summary of a tool call's arguments for the chat
 * stream (mirrors the web client's live rendering for persisted history).
 */
export function describeToolArgs(tool: string, args: unknown): string {
  if (typeof args !== "object" || args === null) return "";
  const a = args as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof a.query === "string") parts.push(`„${a.query.slice(0, 60)}“`);
  if (typeof a.doc_id === "string") parts.push(a.doc_id);
  if (typeof a.section === "string") parts.push(a.section);
  if (typeof a.sheet === "string") parts.push(a.sheet);
  // ask_user: question text lives in the question message — keep the summary empty.
  if (typeof a.page === "number") parts.push(`Seite ${a.page}`);
  if (Array.isArray((a as { cases?: unknown[] }).cases))
    parts.push(`${(a as { cases: unknown[] }).cases.length} Fall/Fälle`);
  if (parts.length === 0 && tool === "list_documents") parts.push("alle Dokumente");
  return parts.join(", ");
}
