import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type ManifestEntry,
  type Message,
  openItemSocket,
  type RuleFinding,
  type Submission,
  type ToolCallRow,
  type WorkItem,
} from "../api.ts";
import { useAuth } from "../auth.tsx";
import { PromptDialog } from "../components/Dialog.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import { FileViewerBody } from "../components/FileViewer.tsx";
import { IffReview } from "../components/IffReview.tsx";
import { showToast } from "../components/Toast.tsx";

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
  durationMs?: number | null;
  /** Stream sort key: execution time (persisted server time or live arrival). */
  at: string;
}

const RUNNABLE = new Set([
  "new",
  "preparsed",
  "awaiting_user",
  "awaiting_signoff",
  "ready_for_export",
  "failed",
  "cancelled",
]);

/** Document-targeted tools whose invocation switches the preview pane. */
const DOC_FOLLOW_TOOLS = new Set([
  "read_document",
  "read_table",
  "list_sheets",
  "ocr_page",
  "ocr_status",
]);

/** Chat stream entry. `rank` breaks timestamp ties: a tool call precedes the
    message it produced, a submission follows its submit_iff call. */
type StreamEntry =
  | { at: string; rank: number; idx: number; kind: "message"; message: Message }
  | { at: string; rank: number; idx: number; kind: "submission"; submission: Submission }
  | { at: string; rank: number; idx: number; kind: "tool"; call: ToolCallView }
  | { at: string; rank: number; idx: number; kind: "event"; text: string; id: number };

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
  const [wsConnected, setWsConnected] = useState(false);
  /** Transient live status lines with arrival timestamps for stream order. */
  const [events, setEvents] = useState<Array<{ id: number; text: string; at: string }>>([]);
  const eventSeq = useRef(0);
  // Tool calls by agent toolCallId: history from the server merged with live
  // WS events, so entries sit at their chronological position in the stream.
  const [toolCalls, setToolCalls] = useState<Map<string, ToolCallView>>(new Map());
  const chatRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  /** Document ids of this item — guards the tool-follow preview switch. */
  const knownDocIds = useRef<Set<string>>(new Set());
  const canWork =
    item?.assigned_user_id === user?.id || user?.role === "teamleader" || user?.role === "admin";

  const refresh = useCallback(() => {
    api
      .item(itemId)
      .then((data) => {
        setItem(data);
        knownDocIds.current = new Set(data.documents?.map((d) => d.docId) ?? []);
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
    api.toolCalls(itemId).then((rows) => {
      setToolCalls((prev) => mergeToolCallHistory(prev, rows));
    });
  }, [itemId]);

  useEffect(() => {
    setItem(null);
    setMessages([]);
    setSubmissions([]);
    setEvents([]);
    setToolCalls(new Map());
    setDraft("");
    setViewerDocId(undefined);
    setWsConnected(false);
    refresh();
    const close = openItemSocket(
      itemId,
      (envelope) => {
        const type = String(envelope.type);
        const text = describeEvent(envelope);
        if (text)
          setEvents((prev) => [
            ...prev.slice(-40),
            { id: ++eventSeq.current, text, at: new Date().toISOString() },
          ]);
        if (
          [
            "run_started",
            "run_running",
            "run_finished",
            "signed_off",
            "signoff_revoked",
            "user_message",
            "question",
            "submission",
            "files_appended",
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
            // Application feel: the document pane follows the agent's activity —
            // a document-targeted tool call switches the preview to that doc.
            const docId = payload.args?.doc_id;
            if (
              typeof payload.toolName === "string" &&
              DOC_FOLLOW_TOOLS.has(payload.toolName) &&
              typeof docId === "string" &&
              knownDocIds.current.has(docId)
            ) {
              setViewerDocId(docId);
            }
            setToolCalls((prev) => {
              const next = new Map(prev);
              next.set(payload.toolCallId!, {
                toolCallId: payload.toolCallId!,
                tool: payload.toolName ?? "?",
                argsSummary: describeArgs(payload.toolName ?? "", payload.args),
                running: true,
                isError: false,
                durationMs: null,
                at: new Date().toISOString(),
              });
              return next;
            });
          }
          if (payload?.type === "tool_execution_end" && payload.toolCallId) {
            setToolCalls((prev) => {
              const current = prev.get(payload.toolCallId!);
              if (!current) return prev;
              const next = new Map(prev);
              next.set(payload.toolCallId!, {
                ...current,
                running: false,
                isError: payload.isError === true,
                durationMs: payload.durationMs ?? null,
              });
              return next;
            });
          }
          if (payload?.type === "message_end") refresh();
        }
      },
      (connected) => setWsConnected(connected),
    );
    return close;
  }, [itemId, refresh, onChanged]);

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
              showToast(e.message);
            });
        } else {
          setDraft(content);
          showToast(err.message);
        }
      });
  };

  /** Sends a multiple-choice option as the answer to the pending question. */
  const answerWith = (messageId: string, option: string): void => {
    api
      .sendMessage(itemId, option, messageId)
      .then(() => refresh())
      .catch((err: Error) => showToast(err.message));
  };

  const startRun = () =>
    api
      .startRun(itemId)
      .then(onChanged)
      .catch((err: Error) => showToast(err.message));
  const signOff = () =>
    api
      .signOff(itemId)
      .then(refresh)
      .catch((err: Error) => showToast(err.message));
  const revokeSignOff = () =>
    api
      .revokeSignOff(itemId)
      .then(refresh)
      .catch((err: Error) => showToast(err.message));
  const isExported = item?.status === "exported";

  // Chat stream: tool calls, messages and IFF submissions interleaved in
  // execution order (ties broken by rank, then insertion index).
  const stream = useMemo<StreamEntry[]>(() => {
    const entries: StreamEntry[] = [
      ...messages.map(
        (message, i): StreamEntry => ({
          at: message.created_at,
          rank: 1,
          idx: i,
          kind: "message",
          message,
        }),
      ),
      ...submissions.map(
        (submission, i): StreamEntry => ({
          at: submission.created_at,
          rank: 2,
          idx: i,
          kind: "submission",
          submission,
        }),
      ),
      ...[...toolCalls.values()].map(
        (call, i): StreamEntry => ({
          at: call.at,
          rank: 0,
          idx: i,
          kind: "tool",
          call,
        }),
      ),
      ...events.map(
        (event, i): StreamEntry => ({
          at: event.at,
          rank: 3,
          idx: i,
          kind: "event",
          text: event.text,
          id: event.id,
        }),
      ),
    ];
    entries.sort((a, b) =>
      a.at === b.at ? (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx) : a.at < b.at ? -1 : 1,
    );
    return entries;
  }, [messages, submissions, toolCalls, events]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reacts to stream/event changes (scroll to newest entry), not the values themselves
  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [stream, events]);

  // Opening the workspace moves keyboard focus into it; Escape closes and
  // Worklist returns focus to the originating row button.
  // Mount-only: focus into the workspace and keep an Escape listener. onClose
  // is read through a ref — the effect must not re-run (and must never steal
  // focus back to the close button) when the parent re-creates the callback.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select")) return;
      onCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selectedDoc = item?.documents.find((d) => d.docId === viewerDocId);
  const hasAcceptedIff = submissions.some((s) => s.accepted === 1);

  // Rename via accessible dialog (assigned clerk or leadership).
  const [renameOpen, setRenameOpen] = useState(false);
  const rename = (title: string): void => {
    const name = title.trim();
    if (!name) return;
    api
      .renameItem(itemId, name)
      .then(() => {
        setRenameOpen(false);
        refresh();
        onChanged();
      })
      .catch((err: Error) => showToast(err.message));
  };

  // Export preview: the conversion the batch export would produce.
  const [preview, setPreview] = useState<{ xml: string; error: string } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const loadPreview = (): void => {
    setPreviewBusy(true);
    api
      .exportPreview(itemId)
      .then((xml) => setPreview({ xml, error: "" }))
      .catch((err: Error) => setPreview({ xml: "", error: err.message }))
      .finally(() => setPreviewBusy(false));
  };

  // Append documents to this existing item (assigned clerk or leadership).
  const appendInput = useRef<HTMLInputElement>(null);
  const [appending, setAppending] = useState(false);
  const appendFiles = (files: FileList | null): void => {
    if (!files || files.length === 0) return;
    setAppending(true);
    const form = new FormData();
    for (const file of files) form.append("file", file);
    api
      .appendFiles(itemId, form)
      .then(() => refresh())
      .catch((err: Error) => showToast(err.message))
      .finally(() => {
        setAppending(false);
        if (appendInput.current) appendInput.current.value = "";
      });
  };

  return (
    <>
      {/* Chat — left of the document preview. */}
      <div className="pane chat-pane">
        <div className="pane-header">
          <button
            type="button"
            className="icon"
            onClick={onClose}
            ref={closeRef}
            title="Schließen (Esc)"
          >
            ✕
          </button>
          <strong>{item?.title ?? "…"}</strong>
          {item && <span className={`badge ${item.status}`}>{item.status}</span>}
          {!wsConnected && (
            <span
              className="badge"
              style={{ color: "var(--warn)" }}
              title="Live-Updates unterbrochen — automatischer Wiederverbindungsversuch läuft"
            >
              offline
            </span>
          )}
          {canWork && item && item.status !== "exported" && (
            <button
              type="button"
              className="icon"
              onClick={() => setRenameOpen(true)}
              title="Vorgang umbenennen"
            >
              ✎
            </button>
          )}
          <span className="spacer" style={{ flex: 1 }} />
          {user?.role === "admin" && item && (
            <a
              className="buttonlike"
              href={api.itemTraceUrl(itemId)}
              title="Klartext-Trace exportieren"
            >
              Trace
            </a>
          )}
          {canWork && item && RUNNABLE.has(item.status) && (
            <button type="button" className="primary" onClick={startRun}>
              Agent starten
            </button>
          )}
          {canWork && item?.status === "awaiting_signoff" && (
            <button type="button" className="primary" onClick={signOff}>
              Freigeben
            </button>
          )}
          {canWork && item?.status === "ready_for_export" && (
            <button type="button" className="danger" onClick={revokeSignOff}>
              Freigabe widerrufen
            </button>
          )}
        </div>

        <ErrorBoundary label="Chat" compact>
          <div className="chat" ref={chatRef}>
            {isExported && (
              <div className="verdict">
                <strong>Vorgang ist exportiert und abgeschlossen.</strong>
              </div>
            )}
            {stream.map((entry) => {
              if (entry.kind === "message")
                return (
                  <MessageBubble
                    key={entry.message.id}
                    message={entry.message}
                    onAnswer={
                      entry.message.id === pendingQuestion?.id
                        ? (option) => answerWith(pendingQuestion.id, option)
                        : undefined
                    }
                  />
                );
              if (entry.kind === "submission")
                return <SubmissionCard key={entry.submission.id} submission={entry.submission} />;
              if (entry.kind === "event")
                return (
                  <div key={entry.id} className="event">
                    {entry.text}
                  </div>
                );
              return <ToolEntryRow key={entry.call.toolCallId} call={entry.call} />;
            })}
          </div>
        </ErrorBoundary>
        {canWork && !isExported && (
          <div className="chat-composer">
            <input
              placeholder={
                pendingQuestion
                  ? "Antwort auf die Rückfrage… (Enter sendet)"
                  : "Nachricht an den Agenten…"
              }
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
            />
            <button type="button" className="primary" onClick={send}>
              Senden
            </button>
          </div>
        )}
      </div>

      {/* Dokument — right of the chat, the source of truth for review. */}
      <div className="pane doc-pane">
        <div className="pane-header">
          <strong>Dokument</strong>
          {item && item.documents.length > 0 && (
            <select
              className="doc-header-select"
              value={viewerDocId ?? ""}
              onChange={(e) => setViewerDocId(e.target.value)}
            >
              {item.documents.map((doc) => (
                <option key={doc.docId} value={doc.docId}>
                  {doc.filename} ({doc.type})
                </option>
              ))}
            </select>
          )}
          {item && hasAcceptedIff && (
            <button type="button" onClick={loadPreview} disabled={previewBusy}>
              {previewBusy ? "Konvertiere…" : "Export-Vorschau"}
            </button>
          )}
          {canWork && !isExported && item && (
            <>
              <input
                ref={appendInput}
                type="file"
                multiple
                onChange={(e) => appendFiles(e.target.files)}
                style={{ display: "none" }}
              />
              <button
                type="button"
                onClick={() => appendInput.current?.click()}
                disabled={appending}
                title="Weitere Dokumente an diesen Vorgang anhängen"
              >
                {appending ? "Lädt…" : "+ Dateien"}
              </button>
            </>
          )}
        </div>
        <div className="pane-body">
          <ErrorBoundary label="Dokumentvorschau" compact>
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
              <p className="muted">
                {item ? "Keine Dokumente im Vorgang — mit „+ Dateien“ anhängen." : "…"}
              </p>
            )}
            {item && (
              <details style={{ marginTop: 10 }}>
                <summary>Metadaten (System-Prompt-Zusatz)</summary>
                <pre className="json" style={{ maxHeight: 240 }}>
                  {item.metadata_set}
                </pre>
              </details>
            )}
          </ErrorBoundary>
          {preview && (
            <details style={{ marginTop: 10 }} open={!preview.error}>
              <summary>Export-Vorschau (aktive Konvertierung)</summary>
              {preview.error ? (
                <div className="findings error">{preview.error}</div>
              ) : (
                <pre className="json" style={{ maxHeight: 360 }}>
                  {preview.xml}
                </pre>
              )}
            </details>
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

        <PromptDialog
          open={renameOpen}
          title="Vorgang umbenennen"
          label="Neue Bezeichnung"
          initialValue={item?.title}
          onSubmit={rename}
          onCancel={() => setRenameOpen(false)}
        />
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
  // ask_user: question text lives in the following question bubble — no duplication.
  if (typeof args.page === "number") parts.push(`Seite ${args.page}`);
  const iff = args as { cases?: unknown[] };
  if (Array.isArray(iff.cases)) parts.push(`${iff.cases.length} Fall/Fälle`);
  if (parts.length === 0 && tool === "list_documents") parts.push("alle Dokumente");
  return parts.join(", ");
}

/** Fold persisted tool-call rows into the live view; a still-running live
    entry is never clobbered by its (duration-less) history row. */
function mergeToolCallHistory(
  live: Map<string, ToolCallView>,
  rows: ToolCallRow[],
): Map<string, ToolCallView> {
  const next = new Map(live);
  for (const row of rows) {
    if (!row.tool_call_id) continue; // legacy/seeded rows without an event id
    const current = next.get(row.tool_call_id);
    if (current?.running) continue;
    next.set(row.tool_call_id, {
      toolCallId: row.tool_call_id,
      tool: row.tool,
      argsSummary: row.args_summary ?? current?.argsSummary ?? "",
      running: false,
      isError: row.is_error === 1,
      durationMs: row.duration_ms,
      at: row.created_at ?? current?.at ?? new Date().toISOString(),
    });
  }
  return next;
}

function ToolEntryRow({ call }: { call: ToolCallView }) {
  return (
    <div className={`tool-entry ${call.isError ? "tool-error" : ""}`}>
      <span className={`tool-dot ${call.running ? "tool-running" : ""}`} />
      <strong>{TOOL_LABELS[call.tool] ?? call.tool}</strong>
      {call.argsSummary && <span className="kv"> — {call.argsSummary}</span>}
      <span className="kv tool-state">
        {call.running
          ? "läuft…"
          : `${call.isError ? "Fehler" : "ok"}${call.durationMs != null ? `, ${(call.durationMs / 1000).toFixed(1)} s` : ""}`}
      </span>
    </div>
  );
}

function describeEvent(envelope: Record<string, unknown>): string {
  const type = String(envelope.type);
  // Only lifecycle lines the stream doesn't already show (the submission
  // card, tool rows and status badge carry the rest).
  if (type === "run_failed") return "— Lauf fehlgeschlagen";
  if (type === "run_finished") {
    const status = (envelope.payload as { status?: string } | undefined)?.status;
    if (status === "accepted") return ""; // the accepted submission card is right there
    return `— Lauf beendet ohne Annahme (${status ?? "?"})`;
  }
  if (type === "signed_off") return "— Freigabe erteilt";
  if (type === "signoff_revoked") return "— Freigabe widerrufen";
  return "";
}

function MessageBubble({
  message,
  onAnswer,
}: {
  message: Message;
  onAnswer?: (option: string) => void;
}) {
  if (message.kind === "question") {
    const parsed = JSON.parse(message.content) as { question: string; options?: string[] };
    return (
      <div className="msg question">
        <strong>Rückfrage:</strong> {parsed.question}
        {onAnswer && parsed.options && parsed.options.length > 0 ? (
          <div className="question-options">
            {parsed.options.map((option) => (
              <button key={option} type="button" onClick={() => onAnswer(option)}>
                {option}
              </button>
            ))}
          </div>
        ) : parsed.options && parsed.options.length > 0 ? (
          <div className="kv">Optionen: {parsed.options.join(" · ")}</div>
        ) : null}
        {!onAnswer && <div className="kv">Bitte im Eingabefeld unten antworten.</div>}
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
        {findings.violations?.map((f) => (
          <div key={`v-${f.rule_id}-${f.path}`} className="error">
            [{f.rule_id}] {f.path}: {f.message}
          </div>
        ))}
        {findings.warnings?.map((w) => (
          <div key={`w-${w.rule_id}-${w.path}`} className="warning">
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
