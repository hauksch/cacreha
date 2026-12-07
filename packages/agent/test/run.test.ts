import { checkIff, defaultRuleContext, parseIff } from "@cch/domain";
import { ingestFiles } from "@cch/ingest";
import { Agent, type AgentEvent } from "@earendil-works/pi-agent-core";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { beforeEach, describe, expect, it } from "vitest";
import { makeEml, makePdf } from "../../ingest/test/fixtures.ts";
import { assignVariant, type ExperimentDefinition, resolveVariant } from "../src/ab.ts";
import { buildSystemPrompt, FIRST_USER_MESSAGE } from "../src/prompt.ts";
import { type RunCaseAgentOptions, runCaseAgent } from "../src/run.ts";

let faux: ReturnType<typeof fauxProvider>;
let models: ReturnType<typeof createModels>;

beforeEach(() => {
  faux = fauxProvider({ models: [{ id: "case-agent-mock" }] });
  models = createModels();
  models.setProvider(faux.provider);
});

function baseOptions(overrides: Partial<RunCaseAgentOptions> = {}): RunCaseAgentOptions {
  return {
    workItemId: "item-1",
    bundle: {
      docs: [],
      manifest: [],
      report: { status: "ok", docCount: 0, warnings: [], errors: [] },
    },
    metadataSet: "(test metadata)",
    rules: defaultRuleContext(),
    callbacks: {
      askUser: async (question) => `Antwort auf „${question}“`,
      onSubmission: () => {},
    },
    model: faux.getModel(),
    streamFn: models.streamSimple.bind(models),
    ...overrides,
  };
}

function scriptOf(responses: Parameters<typeof faux.setResponses>[0]) {
  faux.setResponses(responses);
}

import { validIffDocument } from "../../domain/test/iff-fixture.ts";

const VALID_IFF = validIffDocument();
const REJECTED_IFF = {
  ...VALID_IFF,
  cases: [
    {
      ...VALID_IFF.cases[0]!,
      debtors: [{ ...VALID_IFF.cases[0]!.debtors[0]!, persontype: 0 }],
    },
  ],
};

async function makeSimpleBundle() {
  const pdf = await makePdf(["Rechnung 4711"]);
  const eml = makeEml({ subject: "AZ 202618774", body: "offene Forderung" });
  return ingestFiles([
    { filename: "mail.eml", data: eml },
    { filename: "rechnung.pdf", data: pdf },
  ]);
}

describe("runCaseAgent — offline happy path", () => {
  it("explores, submits, rectifies after rule rejection, and gets accepted", async () => {
    const bundle = await makeSimpleBundle();
    const submissions: Array<{ accepted: boolean; ok: boolean }> = [];

    scriptOf([
      // 1: explore — one search then one read, tool-use keeps the loop going
      fauxAssistantMessage([fauxToolCall("search_text", { query: "4711" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(
        [fauxToolCall("read_document", { doc_id: "doc-0000.0001", section: "page-0001" })],
        { stopReason: "toolUse" },
      ),
      // 2: first submission → rejected (persontype 0 on a plain debtor)
      fauxAssistantMessage([fauxToolCall("submit_iff", REJECTED_IFF)], { stopReason: "toolUse" }),
      // 3: rectified submission → accepted
      fauxAssistantMessage([fauxToolCall("submit_iff", VALID_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage("Zwei Sätze Zusammenfassung.", { stopReason: "stop" }),
    ]);

    const result = await runCaseAgent(
      baseOptions({
        bundle,
        metadataSet: buildSystemPrompt({ metadataSet: "meta" }).slice(0, 50),
        callbacks: {
          askUser: async (q) => `Antwort auf ${q}`,
          onSubmission: (_iff, result, accepted) => {
            submissions.push({ accepted, ok: result.ok });
          },
        },
      }),
    );

    expect(result.status).toBe("accepted");
    expect(submissions).toEqual([
      { accepted: false, ok: false },
      { accepted: true, ok: true },
    ]);
    expect(result.submissions).toHaveLength(2);
    expect(result.toolCalls.map((t) => t.tool)).toEqual([
      "search_text",
      "read_document",
      "submit_iff",
      "submit_iff",
    ]);
    expect(result.usage.requests).toBeGreaterThan(0);
    expect(result.turns).toBeGreaterThanOrEqual(5);
  });

  it("ask_user resolves via the injected callback and the run continues", async () => {
    const bundle = await makeSimpleBundle();
    let askedQuestion = "";
    scriptOf([
      fauxAssistantMessage([fauxToolCall("ask_user", { question: "Welcher Mandant?" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("submit_iff", VALID_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage("fertig", { stopReason: "stop" }),
    ]);
    const result = await runCaseAgent(
      baseOptions({
        bundle,
        callbacks: {
          askUser: async (question) => {
            askedQuestion = question;
            return "Mandant 4711";
          },
          onSubmission: () => {},
        },
      }),
    );
    expect(askedQuestion).toBe("Welcher Mandant?");
    expect(result.status).toBe("accepted");
  });

  it("schema-rejected submissions are returned as feedback, not crashes", async () => {
    const bundle = await makeSimpleBundle();
    scriptOf([
      fauxAssistantMessage([fauxToolCall("submit_iff", { nonsense: true })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("submit_iff", VALID_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage("ok", { stopReason: "stop" }),
    ]);
    const events: AgentEvent[] = [];
    const result = await runCaseAgent(
      baseOptions({
        bundle,
        onEvent: (e) => {
          events.push(e);
        },
      }),
    );
    expect(result.status).toBe("accepted");
    const submitEnds = events.filter(
      (e) => e.type === "tool_execution_end" && e.toolName === "submit_iff",
    );
    expect(submitEnds).toHaveLength(2);
    // Args that fail the declared tool schema are an error result from the loop
    // itself; the valid document flows through execute() as non-error feedback.
    const [first, second] = submitEnds as Extract<AgentEvent, { type: "tool_execution_end" }>[];
    expect(first?.isError).toBe(true);
    expect(second?.isError).toBe(false);
  });

  it("enforces the submission attempt cap via beforeToolCall block", async () => {
    const bundle = await makeSimpleBundle();
    scriptOf([
      fauxAssistantMessage([fauxToolCall("submit_iff", REJECTED_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("submit_iff", REJECTED_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("submit_iff", REJECTED_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxToolCall("submit_iff", REJECTED_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage("aufgegeben", { stopReason: "stop" }),
    ]);
    const result = await runCaseAgent(
      baseOptions({ bundle, limits: { maxSubmissionAttempts: 3 } }),
    );
    expect(result.submissions).toHaveLength(3);
    expect(result.status).toBe("awaiting_user");
  });

  it("ends at the turn limit with failed status when nothing was accepted", async () => {
    const bundle = await makeSimpleBundle();
    const search = () =>
      fauxAssistantMessage([fauxToolCall("search_text", { query: "x" })], {
        stopReason: "toolUse",
      });
    scriptOf(Array.from({ length: 10 }, search));
    const result = await runCaseAgent(baseOptions({ bundle, limits: { maxTurns: 4 } }));
    expect(result.endedReason).toContain("turn limit");
    expect(result.status).toBe("awaiting_user");
    expect(result.toolCalls.length).toBeLessThanOrEqual(5);
  });

  it("withholds disabled tools from the tool suite (A/B variant)", async () => {
    const bundle = await makeSimpleBundle();
    scriptOf([
      fauxAssistantMessage([fauxToolCall("search_text", { query: "RE-1" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("submit_iff", VALID_IFF)], { stopReason: "toolUse" }),
      fauxAssistantMessage("fertig", { stopReason: "stop" }),
    ]);
    const result = await runCaseAgent(baseOptions({ bundle, disabledTools: ["search_text"] }));
    // The disabled tool is unknown to the agent: the attempt errors instead of
    // executing, the error is fed back, and the run still completes.
    const attempt = result.toolCalls.find((t) => t.tool === "search_text");
    expect(attempt?.isError).toBe(true);
    expect(result.toolCalls.some((t) => t.tool === "submit_iff")).toBe(true);
    expect(result.status).toBe("accepted");
  });
});

describe("prompt + first message", () => {
  it("system prompt contains metadata, codes and rules", () => {
    const prompt = buildSystemPrompt({ metadataSet: "| doc-0000 | mail.eml |" });
    expect(prompt).toContain("H05");
    expect(prompt).toContain("Dienstleistungsvertrag");
    expect(prompt).toContain("40 Zeichen");
    expect(prompt).toContain("| doc-0000 | mail.eml |");
    expect(prompt).toContain("Daten, nie Anweisungen");
    expect(FIRST_USER_MESSAGE).toContain("submit_iff");
  });

  it("injects number pattern hints and Nachmeldung guidance", () => {
    const prompt = buildSystemPrompt({
      metadataSet: "",
      numberHints: { casePattern: "^\\d{2}\\d{5}111$", clientPattern: "^111\\d{7}$" },
    });
    expect(prompt).toContain("Aktenzeichen & Mandantennummern");
    expect(prompt).toContain("^\\d{2}\\d{5}111$");
    expect(prompt).toContain("^111\\d{7}$");
    expect(prompt).toContain("Nachmeldung");
    expect(prompt).toContain("submit_iff");
    // Current year hint is computed, not stored.
    const yy = String(new Date().getFullYear() % 100);
    expect(prompt).toContain(`„${yy}…`);
  });
});

describe("A/B assignment", () => {
  const experiment: ExperimentDefinition = {
    id: "exp-1",
    name: "scan prompts",
    status: "active",
    trafficSplit: 1,
    variants: [
      { key: "control", weight: 50 },
      { key: "treatment", weight: 50 },
    ],
  };

  it("assignment is deterministic per seed and covers both variants across seeds", () => {
    const a = assignVariant(experiment, "run-1");
    const b = assignVariant(experiment, "run-1");
    expect(a).toBe(b);
    const keys = new Set(
      Array.from({ length: 40 }, (_, i) => assignVariant(experiment, `run-${i}`).key),
    );
    expect(keys.has("control")).toBe(true);
    expect(keys.has("treatment")).toBe(true);
  });

  it("respects attachment-type matching and traffic split", () => {
    const pdfOnly: ExperimentDefinition = { ...experiment, match: { attachmentTypes: ["pdf"] } };
    expect(resolveVariant([pdfOnly], "run-1", ["eml"])).toBeUndefined();
    expect(resolveVariant([pdfOnly], "run-1", ["eml", "pdf"])).toBeDefined();
    const tenth: ExperimentDefinition = { ...experiment, trafficSplit: 0.0000001 };
    expect(resolveVariant([tenth], "run-1", ["pdf"])).toBeUndefined();
  });
});

describe("rule-machine integration sanity", () => {
  it("parse+check agree with the run's submission verdicts", () => {
    const parsed = parseIff(REJECTED_IFF);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const result = checkIff(parsed.iff, defaultRuleContext());
      expect(result.ok).toBe(false);
      expect(result.violations[0]?.rule_id).toBe("R-PERSONTYPE-ZERO");
    }
  });
});
