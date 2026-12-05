import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  api,
  type Message,
  openItemSocket,
  type RuleFinding,
  type Submission,
  type WorkItem,
} from "../api.ts";
import { useAuth } from "../auth.tsx";
import { IffReview } from "../components/IffReview.tsx";

interface DocumentInfo {
  docId: string;
  filename: string;
  type: string;
  sections: string[];
  notes: string[];
}

export function ItemPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const [item, setItem] = useState<
    (WorkItem & { metadata_set: string; documents: DocumentInfo[] }) | null
  >(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState<string | undefined>();
  const [events, setEvents] = useState<string[]>([]);
  const chatRef = useRef<HTMLDivElement>(null);
  const canWork =
    item?.assigned_user_id === user?.id || user?.role === "teamleader" || user?.role === "admin";

  const refresh = useCallback(() => {
    if (!id) return;
    api
      .item(id)
      .then(setItem)
      .catch(() => {});
    api
      .messages(id)
      .then(setMessages)
      .catch(() => {});
    api
      .submissions(id)
      .then(setSubmissions)
      .catch(() => {});
  }, [id]);

  useEffect(() => {
    refresh();
    if (!id) return;
    const close = openItemSocket(id, (envelope) => {
      const type = String(envelope.type);
      setEvents((prev) => [...prev.slice(-40), describeEvent(envelope)]);
      if (
        ["run_started", "run_running", "run_finished", "signed_off", "user_message"].includes(type)
      )
        refresh();
      if (type === "question" || type === "submission") refresh();
      if (type === "agent_event") {
        const payload = envelope.payload as { type?: string } | undefined;
        if (payload?.type === "message_end") refresh();
      }
    });
    return close;
  }, [id, refresh]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [messages, events]);

  const send = () => {
    if (!id || !draft.trim()) return;
    const content = draft.trim();
    setDraft("");
    api
      .sendMessage(id, content, replyTo)
      .then(() => {
        setReplyTo(undefined);
        refresh();
      })
      .catch((err: Error) => alert(err.message));
  };

  const startRun = () => {
    if (!id) return;
    api.startRun(id).catch((err: Error) => alert(err.message));
  };

  const signOff = () => {
    if (!id) return;
    api
      .signOff(id)
      .then(refresh)
      .catch((err: Error) => alert(err.message));
  };

  if (!item) return <div className="page">lädt…</div>;
  const latestAccepted = [...submissions]
    .reverse()
    .find((s) => s.accepted === 1 && s.status !== "signed_off");
  const latest = [...submissions].reverse()[0];
  const findings = (latest ? JSON.parse(latest.rule_json) : { violations: [], warnings: [] }) as {
    violations: RuleFinding[];
    warnings: RuleFinding[];
  };

  return (
    <div className="page">
      <div className="panel right">
        <Link to="/">← Vorgänge</Link>
        <strong>{item.title}</strong>
        <span className={`badge ${item.status}`}>{item.status}</span>
        <span className="spacer" style={{ flex: 1 }} />
        {canWork && !["running", "queued"].includes(item.status) && (
          <button className="primary" onClick={startRun}>
            Agent starten
          </button>
        )}
        {canWork && item.status === "awaiting_signoff" && (
          <button className="primary" onClick={signOff}>
            Freigeben (Sign-off)
          </button>
        )}
      </div>

      <div className="cols">
        <div>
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
                    Antwort auf Frage ({replyTo.slice(0, 12)}…){" "}
                    <button onClick={() => setReplyTo(undefined)}>x</button>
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
        </div>

        <div>
          <div className="panel">
            <h4>Dokumente</h4>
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
          </div>
          <div className="panel">
            <h4>Metadaten (System-Prompt-Zusatz)</h4>
            <pre className="json" style={{ maxHeight: 320 }}>
              {item.metadata_set}
            </pre>
          </div>
        </div>
      </div>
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
