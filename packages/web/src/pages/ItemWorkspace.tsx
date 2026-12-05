import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type ManifestEntry,
  type Message,
  openItemSocket,
  type RuleFinding,
  type Submission,
  type WorkItem,
} from "../api.ts";
import { useAuth } from "../auth.tsx";
import { FileViewerBody } from "../components/FileViewer.tsx";
import { IffReview } from "../components/IffReview.tsx";

interface DocumentInfo {
  docId: string;
  filename: string;
  type: string;
  sections: string[];
  notes: string[];
}

interface ToolCallView {
  toolCallId: string;
  tool: string;
  argsSummary: string;
  running: boolean;
  isError: boolean;
  durationMs?: number;
}

const RUNNABLE = new Set(["new", "preparsed", "awaiting_user", "failed", "cancelled"]);

/** Chat or stream entry, ordered by timestamp. */
type StreamEntry =
  | { at: string; sort: number; kind: "message"; message: Message }
  | { at: string; sort: number; kind: "submission"; submission: Submission };

/**
 * The embedded workspace for one work item: document preview on the left,
 * chat on the right. The agent's IFF submissions appear inside the chat as
 * formatted cards (findings + case overview) — the review happens against the
 * source document side-by-side.
 */
export function ItemWorkspace({
  itemId,
  onClose,
  onChanged,
}: {
  itemId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const [item, setItem] = useState<
    | (WorkItem & { metadata_set: string; manifest: ManifestEntry[]; documents: DocumentInfo[] })
    | null
  >(null);
  const [viewerDocId, setViewerDocId] = useState<string | undefined>();
  const [messages, setMessages] = useState<Message[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [draft, setDraft] = useState("");
  const [events, setEvents] = useState<string[]>([]);
  const [toolCalls, setToolCalls] = useState<ToolCallView[]>([]);
  const chatRef = useRef<HTMLDivElement>(null);
  const canWork =
    item?.assigned_user_id === user?.id || user?.role === "teamleader" || user?.role === "admin";

  const refresh = useCallback(() => {
    api
      .item(itemId)
      .then((data) => {
        setItem(data);
        // Default to the first document once metadata is available.
        setViewerDocId((current) => current ?? data.documents?.[0]?.docId);
      })
      .catch(() => {});
    api
      .messages(itemId)
      .then(setMessages)
      .catch(() => {});
    api
      .submissions(itemId)
      .then(setSubmissions)
      .catch(() => {});
  }, [itemId]);

  useEffect(() => {
    setItem(null);
    setMessages([]);
    setSubmissions([]);
    setEvents([]);
    setToolCalls([]);
    setDraft("");
    setViewerDocId(undefined);
    refresh();
    const close = openItemSocket(itemId, (envelope) => {
      const type = String(envelope.type);
      setEvents((prev) => [...prev.slice(-40), describeEvent(envelope)]);
      if (
        [
          "run_started",
          "run_running",
          "run_finished",
          "signed_off",
          "user_message",
          "question",
          "submission",
        ].includes(type)
      ) {
        refresh();
        onChanged();
      }
      if (type === "agent_event") {
        const payload = envelope.payload as
          | {
              type?: string;
              toolCallId?: string;
              toolName?: string;
              args?: Record<string, unknown>;
              result?: unknown;
              isError?: boolean;
              durationMs?: number;
            }
          | undefined;
        if (payload?.type === "tool_execution_start" && payload.toolCallId) {
          setToolCalls((prev) => [
            ...prev.filter((t) => t.toolCallId !== payload.toolCallId),
            {
              toolCallId: payload.toolCallId!,
              tool: payload.toolName ?? "?",
              argsSummary: describeArgs(payload.toolName ?? "", payload.args),
              running: true,
              isError: false,
            },
          ]);
        }
        if (payload?.type === "tool_execution_end" && payload.toolCallId) {
          setToolCalls((prev) =>
            prev.map((t) =>
              t.toolCallId === payload.toolCallId
                ? {
                    ...t,
                    running: false,
                    isError: payload.isError === true,
                    durationMs: payload.durationMs,
                  }
                : t,
            ),
          );
        }
        if (payload?.type === "message_end") refresh();
      }
    });
    return close;
  }, [itemId, refresh, onChanged]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages, events, submissions]);

  // A question is pending when the item waits for the user and no answer
  // follows the latest question message.
  const questionIndex = messages.map((m) => m.kind).lastIndexOf("question");
  const pendingQuestion =
    item?.status === "awaiting_user" &&
    questionIndex >= 0 &&
    !messages.slice(questionIndex + 1).some((m) => m.kind === "answer")
      ? messages[questionIndex]
      : undefined;

  const send = () => {
    const content = draft.trim();
    if (!content) return;
    setDraft("");
    const target = pendingQuestion;
    api
      .sendMessage(itemId, content, target?.id)
      .then(() => refresh())
      .catch((err: Error) => {
        if (target) {
          // The question was resolved meanwhile — post as a normal message.
          api
            .sendMessage(itemId, content)
            .then(refresh)
            .catch((e: Error) => {
              setDraft(content);
              alert(e.message);
            });
        } else {
          setDraft(content);
          alert(err.message);
        }
      });
  };

  const startRun = () =>
    api
      .startRun(itemId)
      .then(onChanged)
      .catch((err: Error) => alert(err.message));
  const signOff = () =>
    api
      .signOff(itemId)
      .then(refresh)
      .catch((err: Error) => alert(err.message));
  const revokeSignOff = () =>
    api
      .revokeSignOff(itemId)
      .then(refresh)
      .catch((err: Error) => alert(err.message));
  const isExported = item?.status === "exported";

  // Chat stream: messages and IFF submissions interleaved in order.
  const stream: StreamEntry[] = [
    ...messages.map((message, i): StreamEntry => {
      // created_at can collide (ask_user + question share the second); keep
      // the array order for ties via the index as sub-sort.
      return { at: message.created_at, sort: i, kind: "message", message };
    }),
    ...submissions.map(
      (submission, i): StreamEntry => ({
        at: submission.created_at,
        sort: 1000 + i,
        kind: "submission",
        submission,
      }),
    ),
  ].sort((a, b) => (a.at === b.at ? a.sort - b.sort : a.at < b.at ? -1 : 1));

  const selectedDoc = item?.documents.find((d) => d.docId === viewerDocId);

  return (
    <>
      {/* Document preview — left of the chat, the source of truth for review. */}
      <div className="doc-pane">
        <div className="panel">
          <div className="right">
            <strong>Dokument</strong>
            {item && item.documents.length > 1 && (
              <select
                value={viewerDocId ?? ""}
                onChange={(e) => setViewerDocId(e.target.value)}
                style={{ flex: 1, minWidth: 0 }}
              >
                {item.documents.map((doc) => (
                  <option key={doc.docId} value={doc.docId}>
                    {doc.filename} ({doc.type})
                  </option>
                ))}
              </select>
            )}
            <span className="spacer" style={{ flex: 1 }} />
          </div>
        </div>
        <div className="panel doc-body">
          {selectedDoc && item ? (
            <FileViewerBody
              itemId={itemId}
              doc={{
                docId: selectedDoc.docId,
                filename: selectedDoc.filename,
                type: selectedDoc.type,
                notes: selectedDoc.notes,
              }}
              manifest={item.manifest}
              onOpenDoc={(docId) => setViewerDocId(docId)}
            />
          ) : (
            <p className="muted">{item ? "Keine Dokumente im Vorgang." : "…"}</p>
          )}
          {item && (
            <details style={{ marginTop: 10 }}>
              <summary>Metadaten (System-Prompt-Zusatz)</summary>
              <pre className="json" style={{ maxHeight: 240 }}>
                {item.metadata_set}
              </pre>
            </details>
          )}
        </div>
      </div>

      <div className="chat-pane">
        <div className="panel">
          <div className="right">
            <button className="icon" onClick={onClose} title="Schließen">
              ✕
            </button>
            <strong>{item?.title ?? "…"}</strong>
            {item && <span className={`badge ${item.status}`}>{item.status}</span>}
            <span className="spacer" style={{ flex: 1 }} />
            {canWork && item && RUNNABLE.has(item.status) && (
              <button className="primary" onClick={startRun}>
                Agent starten
              </button>
            )}
            {canWork && item?.status === "awaiting_signoff" && (
              <button className="primary" onClick={signOff}>
                Freigeben
              </button>
            )}
            {canWork && item?.status === "ready_for_export" && (
              <button className="danger" onClick={revokeSignOff}>
                Freigabe widerrufen
              </button>
            )}
          </div>
        </div>

        <div className="panel chat-panel">
          <div className="chat" ref={chatRef}>
            {isExported && (
              <div className="verdict">
                <strong>Vorgang ist exportiert und abgeschlossen.</strong>
              </div>
            )}
            {stream.map((entry) =>
              entry.kind === "message" ? (
                <MessageBubble key={entry.message.id} message={entry.message} />
              ) : (
                <SubmissionCard key={entry.submission.id} submission={entry.submission} />
              ),
            )}
            {toolCalls.length > 0 && (
              <div className="tool-feed">
                {toolCalls.map((t) => (
                  <div key={t.toolCallId} className={`tool-entry ${t.isError ? "tool-error" : ""}`}>
                    <span className={`tool-dot ${t.running ? "tool-running" : ""}`} />
                    <strong>{TOOL_LABELS[t.tool] ?? t.tool}</strong>
                    {t.argsSummary && <span className="kv"> — {t.argsSummary}</span>}
                    <span className="kv tool-state">
                      {t.running
                        ? "läuft…"
                        : `${t.isError ? "Fehler" : "ok"}${t.durationMs !== undefined ? `, ${(t.durationMs / 1000).toFixed(1)} s` : ""}`}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {events.slice(-8).map((e, i) => (
              <div key={`ev-${i}`} className="event">
                {e}
              </div>
            ))}
          </div>
          {canWork && !isExported && (
            <div className="right" style={{ marginTop: 10 }}>
              <input
                style={{ flex: 1 }}
                placeholder={
                  pendingQuestion
                    ? "Antwort auf die Rückfrage… (Enter sendet)"
                    : "Nachricht an den Agenten…"
                }
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && send()}
              />
              <button className="primary" onClick={send}>
                Senden
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

const TOOL_LABELS: Record<string, string> = {
  list_documents: "Dokumentliste",
  read_document: "Dokument lesen",
  search_text: "Textsuche",
  list_sheets: "Tabellenübersicht",
  read_table: "Tabellenausschnitt",
  ocr_page: "OCR",
  ocr_status: "OCR-Status",
  ask_user: "Rückfrage",
  submit_iff: "IFF eingereicht",
};

function describeArgs(tool: string, args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  const parts: string[] = [];
  if (typeof args.query === "string") parts.push(`„${String(args.query).slice(0, 60)}“`);
  if (typeof args.doc_id === "string") parts.push(args.doc_id);
  if (typeof args.section === "string") parts.push(args.section);
  if (typeof args.sheet === "string") parts.push(args.sheet);
  if (typeof args.question === "string") parts.push(`„${String(args.question).slice(0, 70)}…“`);
  if (typeof args.page === "number") parts.push(`Seite ${args.page}`);
  const iff = args as { cases?: unknown[] };
  if (Array.isArray(iff.cases)) parts.push(`${iff.cases.length} Fall/Fälle`);
  if (parts.length === 0 && tool === "list_documents") parts.push("alle Dokumente");
  return parts.join(", ");
}

function describeEvent(envelope: Record<string, unknown>): string {
  const type = String(envelope.type);
  if (type === "run_started") return "— Agent-Lauf gestartet";
  if (type === "run_running") return "— Agent arbeitet…";
  if (type === "run_finished") {
    const status = (envelope.payload as { status?: string } | undefined)?.status;
    return `— Lauf beendet (${status ?? "?"})`;
  }
  if (type === "submission") {
    const accepted = (envelope.payload as { accepted?: boolean } | undefined)?.accepted;
    return accepted ? "— IFF akzeptiert, wartet auf Freigabe" : "— IFF abgelehnt (Regelprüfung)";
  }
  if (type === "signed_off") return "— Freigabe erteilt";
  if (type === "agent_event") {
    const payload = envelope.payload as { type?: string } | undefined;
    if (payload?.type === "turn_end") return "· Antwort abgeschlossen";
  }
  return "";
}

function MessageBubble({ message }: { message: Message }) {
  if (message.kind === "question") {
    const parsed = JSON.parse(message.content) as { question: string; options?: string[] };
    return (
      <div className="msg question">
        <strong>Rückfrage:</strong> {parsed.question}
        {parsed.options && parsed.options.length > 0 && (
          <div className="kv">Optionen: {parsed.options.join(" · ")}</div>
        )}
        <div className="kv">Bitte im Eingabefeld unten antworten.</div>
      </div>
    );
  }
  return <div className={`msg ${message.role}`}>{message.content}</div>;
}

/** The agent's IFF submission, rendered inline in the chat as a review card. */
function SubmissionCard({ submission }: { submission: Submission }) {
  const findings = JSON.parse(submission.rule_json) as {
    violations: RuleFinding[];
    warnings: RuleFinding[];
  };
  const accepted = submission.accepted === 1;
  return (
    <div className={`msg submission ${accepted ? "submission-ok" : "submission-rejected"}`}>
      <div className="right">
        <strong>{accepted ? "IFF eingereicht — angenommen" : "IFF eingereicht — abgelehnt"}</strong>
        {submission.status === "signed_off" && <span className="badge">freigegeben</span>}
        <span className="spacer" style={{ flex: 1 }} />
        <span className="kv">{new Date(submission.created_at).toLocaleString("de-DE")}</span>
      </div>
      <div className="findings">
        {findings.violations?.map((f, i) => (
          <div key={`v${i}`} className="error">
            [{f.rule_id}] {f.path}: {f.message}
          </div>
        ))}
        {findings.warnings?.map((w, i) => (
          <div key={`w${i}`} className="warning">
            [{w.rule_id}] {w.path}: {w.message}
          </div>
        ))}
        {(!findings.violations || findings.violations.length === 0) &&
          (!findings.warnings || findings.warnings.length === 0) && (
            <div className="muted">Keine Auffälligkeiten.</div>
          )}
      </div>
      {accepted && <IffReview iffJson={submission.iff_json} />}
      <details>
        <summary>IFF-JSON</summary>
        <pre className="json">{submission.iff_json}</pre>
      </details>
    </div>
  );
}
