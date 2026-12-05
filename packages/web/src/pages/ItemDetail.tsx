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
import { FileViewer } from "../components/FileViewer.tsx";
import { IffReview } from "../components/IffReview.tsx";

interface DocumentInfo {
  docId: string;
  filename: string;
  type: string;
  sections: string[];
  notes: string[];
}

const RUNNABLE = new Set(["new", "preparsed", "awaiting_user", "failed", "cancelled"]);

/** The embedded chat/review pane for one work item (right side of the worklist). */
export function ItemDetail({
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
  const [replyTo, setReplyTo] = useState<string | undefined>();
  const [events, setEvents] = useState<string[]>([]);
  const chatRef = useRef<HTMLDivElement>(null);
  const canWork =
    item?.assigned_user_id === user?.id || user?.role === "teamleader" || user?.role === "admin";

  const refresh = useCallback(() => {
    api
      .item(itemId)
      .then(setItem)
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
    setDraft("");
    setReplyTo(undefined);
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
        const payload = envelope.payload as { type?: string } | undefined;
        if (payload?.type === "message_end") refresh();
      }
    });
    return close;
  }, [itemId, refresh, onChanged]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages, events]);

  const send = () => {
    if (!draft.trim()) return;
    const content = draft.trim();
    setDraft("");
    api
      .sendMessage(itemId, content, replyTo)
      .then(() => {
        setReplyTo(undefined);
        refresh();
      })
      .catch((err: Error) => alert(err.message));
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

  const latestAccepted = [...submissions]
    .reverse()
    .find((s) => s.accepted === 1 && s.status !== "signed_off");
  const latest = [...submissions].reverse()[0];
  const findings = (latest ? JSON.parse(latest.rule_json) : { violations: [], warnings: [] }) as {
    violations: RuleFinding[];
    warnings: RuleFinding[];
  };

  return (
    <div className="detail-pane">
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
        </div>
      </div>

      <div className="panel">
        <div className="chat" ref={chatRef}>
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} onReply={(mid) => setReplyTo(mid)} />
          ))}
          {events.slice(-8).map((e, i) => (
            <div key={`ev-${i}`} className="event">
              {e}
            </div>
          ))}
        </div>
        {canWork && (
          <div className="right" style={{ marginTop: 10 }}>
            {replyTo && (
              <span className="kv">
                Antwort auf Rückfrage <button onClick={() => setReplyTo(undefined)}>x</button>
              </span>
            )}
            <span className="spacer" style={{ flex: 1 }} />
            <input
              style={{ flex: 1 }}
              placeholder="Nachricht an den Agenten…"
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

      {latest && (
        <div className="panel">
          <h4>Letzte Einreichung {latest.accepted ? "(angenommen)" : "(abgelehnt)"}</h4>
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
          {latestAccepted && <IffReview iffJson={latestAccepted.iff_json} />}
          {latest.accepted ? (
            <details>
              <summary>IFF-JSON</summary>
              <pre className="json">{latest.iff_json}</pre>
            </details>
          ) : null}
        </div>
      )}

      {item && (
        <div className="panel">
          <details>
            <summary>Dokumente & Metadaten ({item.documents.length})</summary>
            <ul className="filelist">
              {item.documents.map((doc) => (
                <li key={doc.docId}>
                  <strong>{doc.filename}</strong>{" "}
                  <span className="kv">
                    ({doc.docId}, {doc.type})
                  </span>
                  {doc.notes.length > 0 && <div className="kv">{doc.notes.join("; ")}</div>}
                </li>
              ))}
            </ul>
            <pre className="json" style={{ maxHeight: 240 }}>
              {item.metadata_set}
            </pre>
          </details>
        </div>
      )}
    </div>
  );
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
    const payload = envelope.payload as { type?: string; toolName?: string } | undefined;
    if (payload?.type === "tool_execution_start") return `· Werkzeug: ${payload.toolName}`;
    if (payload?.type === "turn_end") return "· Antwort abgeschlossen";
  }
  return "";
}

function MessageBubble({
  message,
  onReply,
}: {
  message: Message;
  onReply: (messageId: string) => void;
}) {
  if (message.kind === "question") {
    const parsed = JSON.parse(message.content) as { question: string; options?: string[] };
    return (
      <div className="msg question">
        <strong>Rückfrage:</strong> {parsed.question}
        {parsed.options && parsed.options.length > 0 && (
          <div className="kv">Optionen: {parsed.options.join(" · ")}</div>
        )}
        <div>
          <button onClick={() => onReply(message.id)}>Antworten</button>
        </div>
      </div>
    );
  }
  return <div className={`msg ${message.role}`}>{message.content}</div>;
}
