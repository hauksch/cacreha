import { createHash } from "node:crypto";
import type { Iff, RuleCheckResult, RuleContext } from "@cch/domain";
import type { StBundle } from "@cch/ingest";
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type StreamFn,
  type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import type { Api, AssistantMessage, Model, Usage } from "@earendil-works/pi-ai";
import {
  buildSystemPrompt,
  FIRST_USER_MESSAGE,
  type NumberHints,
  type PromptPatch,
} from "./prompt.ts";
import { listDocumentsTool, readDocumentTool, searchTextTool } from "./tools/documents.ts";
import { askUserTool, type SubmissionState, submitIffTool } from "./tools/interaction.ts";
import { type OcrProvider, ocrPageTool, ocrStatusTool } from "./tools/ocr.ts";
import { listSheetsTool, readTableTool } from "./tools/tables.ts";
import { transcribeDocumentTool } from "./tools/transcribe.ts";
import {
  type AgentRunResult,
  DEFAULT_RUN_LIMITS,
  type RunCallbacks,
  type RunLimits,
  type SubmissionRecord,
  type ToolCallRecord,
  type TranscribeClient,
  type UsageSummary,
} from "./types.ts";

export function argsDigest(args: unknown): { digest: string; length: number } {
  const json = JSON.stringify(args) ?? "";
  return {
    digest: createHash("sha256").update(json).digest("hex").slice(0, 16),
    length: json.length,
  };
}

function emptyUsage(): UsageSummary {
  return {
    requests: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    costTotal: 0,
  };
}

function accumulate(usage: UsageSummary, message: AssistantMessage): void {
  const u: Usage = message.usage;
  usage.requests++;
  usage.input += u.input;
  usage.output += u.output;
  usage.cacheRead += u.cacheRead;
  usage.cacheWrite += u.cacheWrite;
  usage.totalTokens += u.totalTokens;
  usage.costTotal += u.cost?.total ?? 0;
}

export interface RunCaseAgentOptions {
  workItemId: string;
  bundle: StBundle;
  metadataSet: string;
  rules: RuleContext;
  callbacks: RunCallbacks;
  model: Model<Api>;
  streamFn: StreamFn;
  thinkingLevel?: ThinkingLevel;
  limits?: Partial<RunLimits>;
  systemPromptPatch?: PromptPatch;
  /** Tool names withheld for this run (A/B variant `disabledTools`). */
  disabledTools?: string[];
  /** Deployment-configured number pattern hints (Aktenzeichen/Mandant). */
  numberHints?: NumberHints;
  itemContext?: string;
  /** Overrides the opening user message (e.g. rework runs after sign-off). */
  firstUserMessage?: string;
  /** Prior transcript for follow-up runs (e.g. user answered an earlier ask_user). */
  priorMessages?: AgentMessage[];
  ocr?: OcrProvider;
  /** AI transcription side-request client; registered as a tool when present. */
  transcription?: TranscribeClient;
  /** Live event tap for UI streaming (assistant deltas, tool progress). */
  onEvent?: (event: AgentEvent) => void | Promise<void>;
}

/**
 * One agent run over one work item: builds the tool suite from the ingest
 * bundle, assembles the system prompt, drives the pi agent loop and records
 * usage, tool-call stats and IFF submissions.
 */
export async function runCaseAgent(options: RunCaseAgentOptions): Promise<AgentRunResult> {
  const limits: RunLimits = { ...DEFAULT_RUN_LIMITS, ...options.limits };
  const usage = emptyUsage();
  const toolCalls: ToolCallRecord[] = [];
  const submissions: SubmissionRecord[] = [];
  const submissionState: SubmissionState = { attempts: 0 };
  const pendingArgs = new Map<string, unknown>();
  let turns = 0;
  let endedReason: string | undefined;
  let seq = 0;

  const callbacks: RunCallbacks = {
    ...options.callbacks,
    onSubmission: (iff, result, accepted) => {
      submissions.push({ iff, result, accepted });
      return options.callbacks.onSubmission(iff, result, accepted);
    },
  };

  const disabled = new Set(options.disabledTools ?? []);
  // Extraction paths are registered per deployment toggle: the deployment
  // enables local OCR, AI transcription or both — with both enabled the model
  // chooses the path per document. With neither, the agent must ask the user.
  const tools: AgentTool<any>[] = [
    listDocumentsTool(options.bundle),
    readDocumentTool(options.bundle),
    searchTextTool(options.bundle),
    listSheetsTool(options.bundle),
    readTableTool(options.bundle),
    ...(options.ocr
      ? [
          ocrStatusTool(options.bundle, options.ocr, options.transcription),
          ocrPageTool(options.bundle, options.ocr),
        ]
      : []),
    ...(options.transcription
      ? [transcribeDocumentTool(options.bundle, options.transcription)]
      : []),
    askUserTool(callbacks),
    submitIffTool(callbacks, options.rules, submissionState, options.workItemId),
  ].filter((tool) => !disabled.has(tool.name));

  const extractionMode: "both" | "ocr" | "ai" | undefined = options.ocr
    ? options.transcription
      ? "both"
      : "ocr"
    : options.transcription
      ? "ai"
      : undefined;

  const systemPrompt = buildSystemPrompt({
    metadataSet: options.metadataSet,
    eventCodes: options.rules.eventCodes,
    itemContext: options.itemContext,
    numberHints: options.numberHints,
    extractionMode,
    patch: options.systemPromptPatch,
  });

  const agent = new Agent({
    streamFn: options.streamFn,
    initialState: {
      systemPrompt,
      tools,
      model: options.model,
      thinkingLevel: options.thinkingLevel,
      ...(options.priorMessages?.length ? { messages: options.priorMessages } : {}),
    },
    beforeToolCall: async (context) => {
      if (
        context.toolCall.name === "submit_iff" &&
        submissionState.attempts >= limits.maxSubmissionAttempts
      ) {
        return {
          block: true,
          reason: `Maximale Anzahl von Einreichungen (${limits.maxSubmissionAttempts}) erreicht. Beende die Ausführung — der Sachbearbeiter übernimmt.`,
          terminate: true,
        };
      }
      return undefined;
    },
    finishTurn: (turn) => {
      turns++;
      accumulate(usage, turn.message);
      if (turns >= limits.maxTurns) {
        endedReason = `turn limit (${limits.maxTurns}) reached`;
        return { action: "end" };
      }
      if (usage.input > limits.maxInputTokens || usage.output > limits.maxOutputTokens) {
        endedReason = `token budget exceeded (in ${usage.input}/${limits.maxInputTokens}, out ${usage.output}/${limits.maxOutputTokens})`;
        return { action: "end" };
      }
      return undefined;
    },
  });

  agent.subscribe(async (event: AgentEvent) => {
    if (event.type === "tool_execution_start") {
      pendingArgs.set(event.toolCallId, event.args);
    }
    if (event.type === "tool_execution_end") {
      const { digest, length } = argsDigest(pendingArgs.get(event.toolCallId));
      pendingArgs.delete(event.toolCallId);
      toolCalls.push({
        seq: seq++,
        toolCallId: event.toolCallId,
        tool: event.toolName,
        argsDigest: digest,
        argsLength: length,
        durationMs: event.durationMs,
        isError: event.isError,
      });
    }
    if (options.onEvent) await options.onEvent(event);
  });

  try {
    await agent.prompt(options.firstUserMessage ?? FIRST_USER_MESSAGE);
    await agent.waitForIdle();
  } catch (error) {
    endedReason = `run failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  const status = submissions.some((s) => s.accepted)
    ? "accepted"
    : endedReason !== undefined &&
        !endedReason.startsWith("token budget") &&
        !endedReason.startsWith("turn limit")
      ? "failed"
      : "awaiting_user";

  return {
    status,
    endedReason,
    usage,
    toolCalls,
    submissions,
    turns,
  };
}
