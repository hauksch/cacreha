import type { Iff, RuleCheckResult, RuleContext } from "@cch/domain";
import type { StBundle } from "@cch/ingest";

/** Callbacks the run loop and tools use to talk to the host application. */
export interface RunCallbacks {
  /**
   * Post a question into the item chat and resolve with the user's reply.
   * The host marks the item `awaiting_user` until the promise resolves; an
   * abort must reject the promise.
   */
  askUser(question: string, options?: string[]): Promise<string>;
  /** Called for every `submit_iff` with the rule-machine verdict. */
  onSubmission(iff: Iff, result: RuleCheckResult, accepted: boolean): void | Promise<void>;
  /** Human-readable summary text of an accepted IFF, shown in review UI. */
  onAssistantText?(text: string): void | Promise<void>;
}

export interface ToolCallRecord {
  seq: number;
  /** Correlates the record with agent events (and persisted rows). */
  toolCallId: string;
  tool: string;
  /** SHA-256 digest of the JSON arguments — never the raw args (PII). */
  argsDigest: string;
  argsLength: number;
  durationMs?: number;
  isError: boolean;
}

export interface UsageSummary {
  requests: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costTotal: number;
}

export interface RunLimits {
  maxTurns: number;
  maxInputTokens: number;
  maxOutputTokens: number;
  maxSubmissionAttempts: number;
}

export const DEFAULT_RUN_LIMITS: RunLimits = {
  maxTurns: 24,
  maxInputTokens: 400_000,
  maxOutputTokens: 64_000,
  maxSubmissionAttempts: 3,
};

export type RunStatus = "accepted" | "awaiting_user" | "failed";

/**
 * Side-request client for AI transcription: sends a page image to a
 * configurable vision model and returns its text. The image never enters the
 * agent's own conversation — only the transcription text does. Implemented
 * server-side (API keys stay there); the tool receives it injected.
 */
export interface TranscribeClient {
  /** Availability for status output (model id or the reason it is off). */
  status(): Promise<{ available: true; model: string } | { available: false; reason: string }>;
  /** One transcription request: image in, text out. Throws on failure. */
  transcribe(input: {
    docId: string;
    image: Buffer;
    mimeType: string;
    prompt?: string;
  }): Promise<{ text: string; model: string }>;
}

export interface SubmissionRecord {
  iff: Iff;
  result: RuleCheckResult;
  accepted: boolean;
}

export interface AgentRunResult {
  status: RunStatus;
  endedReason?: string;
  usage: UsageSummary;
  toolCalls: ToolCallRecord[];
  submissions: SubmissionRecord[];
  turns: number;
}
