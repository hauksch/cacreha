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

export interface IffCase {
  clientno: string;
  existing_case_number: string | null;
  debtor: DebtorShape | null;
  subdebtors: DebtorShape[];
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
  if (["POST", "PUT", "DELETE"].includes(method)) headers["x-cch-request"] = "1";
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
        manifest: Array<Record<string, unknown>>;
        documents: Array<{
          docId: string;
          filename: string;
          type: string;
          sections: string[];
          notes: string[];
        }>;
      }
    >("GET", `/api/v1/items/${id}`),
  messages: (id: string) => request<Message[]>("GET", `/api/v1/items/${id}/messages`),
  sendMessage: (id: string, content: string, messageId?: string) =>
    request<{ id?: string }>("POST", `/api/v1/items/${id}/messages`, {
      content,
      message_id: messageId,
    }),
  startRun: (id: string) => request<{ run_id: string }>("POST", `/api/v1/items/${id}/runs`, {}),
  submissions: (id: string) => request<Submission[]>("GET", `/api/v1/items/${id}/submissions`),
  signOff: (id: string) => request<{ ok: true }>("POST", `/api/v1/items/${id}/signoff`, {}),
  assign: (id: string, userId: string | null) =>
    request<{ ok: true }>("POST", `/api/v1/items/${id}/assign`, { user_id: userId }),
  deleteItem: (id: string) => request<{ ok: true }>("DELETE", `/api/v1/items/${id}?confirm=true`),
  upload: (form: FormData) => request<WorkItem>("POST", "/api/v1/items", form, true),
  exportZip: (allReady: boolean, itemIds?: string[]) =>
    request<Response>("POST", "/api/v1/export", { all_ready: allReady, item_ids: itemIds }, true),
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
  experiments: () => request<Array<Record<string, unknown>>>("GET", "/api/v1/experiments"),
  setExperiments: (definitions: Array<Record<string, unknown>>) =>
    request<{ ok: true }>("POST", "/api/v1/experiments", definitions),
  queueRuns: (itemIds: string[]) =>
    request<{ job_ids: string[] }>("POST", "/api/v1/queue/runs", { item_ids: itemIds }),
};

/** Subscribe to an item's live channel. Returns a close function. */
export function openItemSocket(
  itemId: string,
  onEvent: (envelope: Record<string, unknown>) => void,
): () => void {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${proto}://${location.host}/ws?item=${encodeURIComponent(itemId)}`);
  socket.onmessage = (event) => {
    try {
      onEvent(JSON.parse(event.data as string) as Record<string, unknown>);
    } catch {
      /* ignore malformed frames */
    }
  };
  return () => socket.close();
}
