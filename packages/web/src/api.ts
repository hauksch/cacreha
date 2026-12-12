/** API client. Session-cookie auth; mutating requests carry the CSRF header. */
export interface User {
  id: string;
  name: string;
  role: "admin" | "teamleader" | "clerk" | "system";
}

export interface WorkItem {
  id: string;
  title: string;
  status: string;
  assigned_user_id: string | null;
  source: string;
  created_at: string;
  attachment_types: string[];
}

export interface Message {
  id: string;
  role: string;
  kind: string;
  content: string;
  created_at: string;
}

/** Persisted tool call (history), ordered by execution time. */
export interface ToolCallRow {
  tool_call_id: string | null;
  run_id: string;
  tool: string;
  args_summary: string | null;
  duration_ms: number | null;
  is_error: number;
  created_at: string | null;
}

export interface Submission {
  id: string;
  accepted: number;
  status: string;
  iff_json: string;
  rule_json: string;
  created_at: string;
  signed_off_at: string | null;
}

export interface RuleFinding {
  rule_id: string;
  case_index: number;
  path: string;
  severity: "error" | "warning";
  message: string;
}

export interface ExperimentDefinition {
  id: string;
  name: string;
  status: string;
  trafficSplit: number;
  match?: { attachmentTypes?: string[] };
  variants: Array<{
    key: string;
    weight: number;
    promptPatch?: { prepend?: string; append?: string; override?: string };
    disabledTools?: string[];
    model?: string;
    thinkingLevel?: string;
  }>;
}

export interface ExportAdapterConfig {
  script: string | null;
  xsd: string | null;
  name: string | null;
}

export interface AdapterTestResult {
  name: string;
  description: string;
  ok: boolean;
  convertError?: string;
  wellFormed: boolean;
  xsdErrors: string[];
  xmlFiles: string[];
  logs: string[];
  preview: string;
  durationMs: number;
}

export interface ManifestEntry {
  docId: string;
  filename: string;
  type: string;
  status: string;
  detail?: string;
  children?: string[];
}

export interface GridData {
  columns: string[];
  rows: string[][];
  totalRows: number;
  sheet?: string;
  sheetNames?: string[];
}

export interface DocSections {
  docId: string;
  filename: string;
  type: string;
  notes: string[];
  sections: Array<{ name: string; content: string }>;
}

export interface IffCase {
  clientno: string;
  existing_case_number: string | null;
  debtors: DebtorShape[];
  events: Array<{
    code: string;
    amount: number;
    date: string;
    voucher_no?: string;
    interest?: { definition: string };
  }>;
}

export interface DebtorShape {
  name: { first_name: string; name1: string; name2: string; name3: string };
  persontype: number;
  legalform: string;
  address: { street: string; zip: string; city: string; country: string };
}

async function request<T>(method: string, url: string, body?: unknown, raw = false): Promise<T> {
  const headers: Record<string, string> = {};
  // Must mirror the server's mutating list (app.ts) exactly.
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) headers["x-cch-request"] = "1";
  if (body !== undefined && !raw) headers["content-type"] = "application/json";
  const response = await fetch(url, {
    method,
    headers,
    credentials: "same-origin",
    body: body === undefined ? undefined : raw ? (body as FormData) : JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error((detail as { error?: string }).error ?? `HTTP ${response.status}`);
  }
  if (raw) return response as unknown as T;
  return (await response.json()) as T;
}

export const api = {
  login: (name: string, password: string) =>
    request<{ user: User }>("POST", "/api/v1/auth/login", { name, password }),
  logout: () => request<{ ok: true }>("POST", "/api/v1/auth/logout", {}),
  me: () => request<{ user: User; demo: boolean }>("GET", "/api/v1/auth/me"),
  demoInfo: () =>
    request<{ demo: boolean; accounts?: Array<{ name: string; role: string; password: string }> }>(
      "GET",
      "/api/v1/demo/info",
    ),
  users: () => request<User[]>("GET", "/api/v1/users"),
  createUser: (name: string, role: string, password: string) =>
    request<User>("POST", "/api/v1/users", { name, role, password }),
  items: (filter: { status?: string; assignee?: string } = {}) => {
    const params = new URLSearchParams(
      Object.entries(filter).filter(([, v]) => v) as [string, string][],
    );
    return request<WorkItem[]>("GET", `/api/v1/items?${params}`);
  },
  item: (id: string) =>
    request<
      WorkItem & {
        metadata_set: string;
        manifest: ManifestEntry[];
        documents: Array<{
          docId: string;
          filename: string;
          type: string;
          sections: string[];
          notes: string[];
        }>;
      }
    >("GET", `/api/v1/items/${id}`),
  /** Raw file bytes for the builtin viewers (<iframe>/<img>) — same-origin cookies apply. */
  fileContentUrl: (itemId: string, docId: string) =>
    `/api/v1/items/${itemId}/files/${docId}/content`,
  /** Mail HTML endpoint used as the sandboxed iframe `src` (carries its own CSP). */
  mailHtmlUrl: (itemId: string, docId: string) =>
    `/api/v1/items/${itemId}/files/${docId}/mail-html`,
  fetchGrid: (
    itemId: string,
    docId: string,
    opts: { sheet?: string; start?: number; max?: number } = {},
  ) => {
    const params = new URLSearchParams();
    if (opts.sheet) params.set("sheet", opts.sheet);
    if (opts.start !== undefined) params.set("start", String(opts.start));
    if (opts.max !== undefined) params.set("max", String(opts.max));
    return request<GridData>("GET", `/api/v1/items/${itemId}/files/${docId}/grid?${params}`);
  },
  fetchDocSections: (itemId: string, docId: string) =>
    request<DocSections>("GET", `/api/v1/items/${itemId}/docs/${docId}`),
  /** null when the mail has no HTML alternative. */
  fetchMailHtml: async (itemId: string, docId: string): Promise<string | null> => {
    const response = await fetch(`/api/v1/items/${itemId}/files/${docId}/mail-html`, {
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    return response.text();
  },
  messages: (id: string) => request<Message[]>("GET", `/api/v1/items/${id}/messages`),
  toolCalls: (id: string) => request<ToolCallRow[]>("GET", `/api/v1/items/${id}/tool-calls`),
  sendMessage: (id: string, content: string, messageId?: string) =>
    request<{ id?: string }>("POST", `/api/v1/items/${id}/messages`, {
      content,
      message_id: messageId,
    }),
  startRun: (id: string) => request<{ run_id: string }>("POST", `/api/v1/items/${id}/runs`, {}),
  submissions: (id: string) => request<Submission[]>("GET", `/api/v1/items/${id}/submissions`),
  revokeSignOff: (id: string) =>
    request<{ ok: true }>("POST", `/api/v1/items/${id}/revoke-signoff`, {}),
  signOff: (id: string) => request<{ ok: true }>("POST", `/api/v1/items/${id}/signoff`, {}),
  assign: (id: string, userId: string | null) =>
    request<{ ok: true }>("POST", `/api/v1/items/${id}/assign`, { user_id: userId }),
  deleteItem: (id: string) => request<{ ok: true }>("DELETE", `/api/v1/items/${id}?confirm=true`),
  upload: (form: FormData) => request<WorkItem>("POST", "/api/v1/items", form, true),
  /** Manual creation: an empty work item with only a title. */
  createEmptyItem: (title: string) => request<WorkItem>("POST", "/api/v1/items", { title }),
  /** Appends documents to an existing work item. */
  appendFiles: (id: string, form: FormData) =>
    request<WorkItem>("POST", `/api/v1/items/${id}/files`, form, true),
  renameItem: (id: string, title: string) =>
    request<{ ok: true; title: string }>("PATCH", `/api/v1/items/${id}`, { title }),
  /** Conversion result (XML) of the latest IFF submission with the active adapter. */
  exportPreview: async (id: string): Promise<string> => {
    const response = await fetch(`/api/v1/items/${id}/export-preview`, {
      credentials: "same-origin",
      headers: { "x-cch-request": "1" },
    });
    if (response.ok) return response.text();
    const detail = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error((detail as { error?: string }).error ?? `HTTP ${response.status}`);
  },
  exportZip: (allReady: boolean, itemIds?: string[]) =>
    request<Response>("POST", "/api/v1/export", { all_ready: allReady, item_ids: itemIds }, true),
  usersDetailed: () =>
    request<
      Array<{
        id: string;
        name: string;
        role: User["role"];
        disabled: boolean;
        hasPassword: boolean;
        hasApiKey: boolean;
        created_at: string;
      }>
    >("GET", "/api/v1/users/detailed"),
  updateUser: (id: string, patch: { role?: string; password?: string; disabled?: boolean }) =>
    request<User>("PATCH", `/api/v1/users/${id}`, patch),
  rotateApiKey: (id: string) => request<{ key: string }>("POST", `/api/v1/users/${id}/api-key`, {}),
  clients: () =>
    request<
      Array<{ id: string; clientno: string; name: string; settings: Record<string, unknown> }>
    >("GET", "/api/v1/clients"),
  createClient: (clientno: string, name: string, settings?: Record<string, unknown>) =>
    request<{ id: string }>("POST", "/api/v1/clients", { clientno, name, settings }),
  updateClient: (
    id: string,
    patch: { clientno?: string; name?: string; settings?: Record<string, unknown> },
  ) => request<{ id: string }>("PATCH", `/api/v1/clients/${id}`, patch),
  deleteClient: (id: string) => request<{ ok: boolean }>("DELETE", `/api/v1/clients/${id}`),
  getConfig: () =>
    request<{
      retentionDays: number;
      eventCodes: Array<{ code: string; label: string; category: string; sign: string | null }>;
    }>("GET", "/api/v1/config"),
  saveEventCodes: (
    codes: Array<{ code: string; label: string; category: string; sign: string | null }>,
  ) => request<{ ok: true }>("POST", "/api/v1/config/event-codes", codes),
  getAiConfig: () =>
    request<{
      provider: string;
      model: string;
      thinkingLevel: string;
      baseUrls: Record<string, string>;
    }>("GET", "/api/v1/config/ai"),
  patchAiConfig: (patch: {
    provider?: string;
    model?: string;
    thinkingLevel?: string;
    baseUrls?: Record<string, string>;
  }) =>
    request<{
      provider: string;
      model: string;
      thinkingLevel: string;
      baseUrls: Record<string, string>;
    }>("PATCH", "/api/v1/config/ai", patch),
  getTranscription: () =>
    request<{
      apiStyle: "anthropic" | "openai";
      model: string;
      baseUrl: string;
      apiKeyEnv: string;
      promptDefault: string;
      maxChars: number;
    }>("GET", "/api/v1/config/transcription"),
  patchTranscription: (patch: {
    apiStyle?: "anthropic" | "openai";
    model?: string;
    baseUrl?: string;
    apiKeyEnv?: string;
    promptDefault?: string;
    maxChars?: number;
  }) =>
    request<{
      apiStyle: "anthropic" | "openai";
      model: string;
      baseUrl: string;
      apiKeyEnv: string;
      promptDefault: string;
      maxChars: number;
    }>("PATCH", "/api/v1/config/transcription", patch),
  getExtraction: () => request<{ ocr: boolean; ai: boolean }>("GET", "/api/v1/config/extraction"),
  patchExtraction: (patch: { ocr?: boolean; ai?: boolean }) =>
    request<{ ocr: boolean; ai: boolean }>("PATCH", "/api/v1/config/extraction", patch),
  patchConfig: (patch: { retentionDays?: number }) =>
    request<{ retentionDays: number }>("PATCH", "/api/v1/config", patch),
  getExportAdapter: () => request<ExportAdapterConfig>("GET", "/api/v1/config/export-adapter"),
  setExportAdapter: (patch: {
    script?: string | null;
    xsd?: string | null;
    name?: string | null;
  }) => request<ExportAdapterConfig>("PUT", "/api/v1/config/export-adapter", patch),
  testExportAdapter: (draft?: { script?: string | null; xsd?: string | null }) =>
    request<{ results: AdapterTestResult[] }>(
      "POST",
      "/api/v1/config/export-adapter/test",
      draft ?? {},
    ),
  getNumberHints: () =>
    request<{ casePattern: string; clientPattern: string }>("GET", "/api/v1/config/number-hints"),
  setNumberHints: (patch: { casePattern?: string; clientPattern?: string }) =>
    request<{ casePattern: string; clientPattern: string }>(
      "PATCH",
      "/api/v1/config/number-hints",
      patch,
    ),
  promptPreview: (patch?: { prepend?: string; override?: string; append?: string }) =>
    request<{ prompt: string }>("POST", "/api/v1/config/prompt-preview", patch ?? {}),
  itemTraceUrl: (itemId: string) => `/api/v1/items/${itemId}/trace`,
  setExperimentStatus: (id: string, status: string) =>
    request<{ ok: true }>("POST", `/api/v1/experiments/${id}/status`, { status }),
  reportingOverview: (days = 14) =>
    request<{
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
    }>("GET", `/api/v1/reporting/overview?days=${days}`),
  experimentReport: (id: string) =>
    request<{
      experimentId: string;
      experimentName: string;
      status: string;
      controlKey: string;
      variants: Array<{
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
      }>;
      comparison: {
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
    }>("GET", `/api/v1/reporting/experiments/${id}/report`),
  monitoringUsage: () =>
    request<{
      aggregate: Record<string, number>;
      by_variant: Record<string, Record<string, number>>;
    }>("GET", "/api/v1/monitoring/usage"),
  monitoringTools: () =>
    request<Array<{ tool: string; calls: number; avg_ms: number; errors: number }>>(
      "GET",
      "/api/v1/monitoring/tools",
    ),
  monitoringViolations: () =>
    request<Record<string, number>>("GET", "/api/v1/monitoring/violations"),
  audit: () =>
    request<
      Array<{
        actor_id: string;
        action: string;
        target: string;
        detail: string;
        created_at: string;
      }>
    >("GET", "/api/v1/audit"),
  experiments: () => request<ExperimentDefinition[]>("GET", "/api/v1/experiments"),
  setExperiments: (definitions: ExperimentDefinition[]) =>
    request<{ ok: true }>("POST", "/api/v1/experiments", definitions),
  queueJobs: () =>
    request<
      Array<{
        id: string;
        kind: string;
        status: string;
        created_at: string;
        finished_at: string | null;
        error: string | null;
      }>
    >("GET", "/api/v1/queue/jobs"),
  queueRuns: (itemIds: string[]) =>
    request<{ job_ids: string[] }>("POST", "/api/v1/queue/runs", { item_ids: itemIds }),
};

/**
 * Per-item live channel with automatic reconnect (exponential backoff, 30 s
 * cap) and a connection-state callback so the UI can show a stale indicator
 * while disconnected. Returns the close function; reconnects stop on close.
 */
export function openItemSocket(
  itemId: string,
  onEvent: (envelope: Record<string, unknown>) => void,
  onState?: (connected: boolean) => void,
): () => void {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  let socket: WebSocket | null = null;
  let closedByCaller = false;
  let attempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = (): void => {
    socket = new WebSocket(`${proto}://${location.host}/ws?item=${encodeURIComponent(itemId)}`);
    socket.onopen = () => {
      attempt = 0;
      onState?.(true);
    };
    socket.onmessage = (event) => {
      try {
        onEvent(JSON.parse(event.data as string) as Record<string, unknown>);
      } catch {
        /* ignore malformed frames */
      }
    };
    socket.onclose = () => {
      onState?.(false);
      if (closedByCaller) return;
      // Exponential backoff: 1s, 2s, 4s, … capped at 30s.
      const delay = Math.min(30_000, 1000 * 2 ** attempt++);
      reconnectTimer = setTimeout(connect, delay);
    };
    socket.onerror = () => socket?.close();
  };

  connect();
  return () => {
    closedByCaller = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    socket?.close();
  };
}
