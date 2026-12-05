import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, type User, type WorkItem } from "../api.ts";
import { useAuth } from "../auth.tsx";

const STATUS_LABELS: Record<string, string> = {
  new: "neu",
  preparsed: "aufbereitet",
  queued: "in Warteschlange",
  running: "läuft",
  awaiting_user: "wartet auf Antwort",
  awaiting_signoff: "wartet auf Freigabe",
  ready_for_export: "exportbereit",
  exported: "exportiert",
  failed: "fehlgeschlagen",
  cancelled: "abgebrochen",
};

export function WorklistPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<WorkItem[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const isLeader = user?.role === "teamleader" || user?.role === "admin";

  const refresh = useCallback(() => {
    api
      .items({ status: statusFilter || undefined })
      .then(setItems)
      .catch(() => setItems([]));
  }, [statusFilter]);

  useEffect(() => {
    refresh();
    api
      .users()
      .then(setUsers)
      .catch(() => {});
    const timer = setInterval(refresh, 4000);
    return () => clearInterval(timer);
  }, [refresh]);

  const upload = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    const form = new FormData();
    form.append("title", files[0]?.name ?? "Vorgang");
    for (const file of files) form.append("file", file);
    api
      .upload(form)
      .then(() => refresh())
      .finally(() => {
        setUploading(false);
        if (fileInput.current) fileInput.current.value = "";
      });
  };

  const assign = (itemId: string, userId: string | null) => {
    api
      .assign(itemId, userId)
      .then(refresh)
      .catch((err: Error) => alert(err.message));
  };

  const remove = (itemId: string) => {
    if (!window.confirm("Vorgang wirklich löschen? Quelldateien werden entfernt.")) return;
    api
      .deleteItem(itemId)
      .then(refresh)
      .catch((err: Error) => alert(err.message));
  };

  const batchRun = () => {
    const ready = items.filter((i) => ["preparsed", "new"].includes(i.status)).map((i) => i.id);
    if (ready.length === 0) return;
    if (!window.confirm(`Batch-Start für ${ready.length} Vorgänge?`)) return;
    api.queueRuns(ready).then(() => refresh());
  };

  return (
    <div className="page">
      <div className="panel right">
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Alle Status</option>
          {Object.entries(STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <span className="spacer" style={{ flex: 1 }} />
        <input
          ref={fileInput}
          type="file"
          multiple
          onChange={(e) => upload(e.target.files)}
          style={{ display: "none" }}
        />
        <button className="primary" onClick={() => fileInput.current?.click()} disabled={uploading}>
          {uploading ? "Lädt hoch…" : "Vorgang anlegen (Upload)"}
        </button>
        {isLeader && <button onClick={batchRun}>Batch-Start</button>}
        <button
          onClick={() =>
            api
              .exportZip(true)
              .then((res) => res.blob())
              .then(saveZip)
          }
        >
          Export ZIP (alle freigegebenen)
        </button>
      </div>

      <div className="panel">
        <table className="list">
          <thead>
            <tr>
              <th>Vorgang</th>
              <th>Status</th>
              <th>Typen</th>
              <th>Zugewiesen</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const canWork = item.assigned_user_id === user?.id || isLeader;
              return (
                <tr key={item.id}>
                  <td>
                    <Link to={`/items/${item.id}`}>{item.title}</Link>
                    <div className="kv">
                      {new Date(item.created_at).toLocaleString("de-DE")} ·{" "}
                      {item.source === "api" ? "Postfach" : "Upload"}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${item.status}`}>
                      {STATUS_LABELS[item.status] ?? item.status}
                    </span>
                  </td>
                  <td className="kv">{item.attachment_types.join(", ")}</td>
                  <td>{userName(users, item.assigned_user_id) ?? <em className="muted">—</em>}</td>
                  <td className="right">
                    {isLeader && (
                      <select
                        value={item.assigned_user_id ?? ""}
                        onChange={(e) => assign(item.id, e.target.value || null)}
                      >
                        <option value="">nicht zugewiesen</option>
                        {users
                          .filter((u) => u.role === "clerk" || u.role === "teamleader")
                          .map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                      </select>
                    )}
                    {!isLeader && item.assigned_user_id === user?.id && (
                      <button onClick={() => assign(item.id, null)}>Zuweisung lösen</button>
                    )}
                    {canWork && (
                      <button className="danger" onClick={() => remove(item.id)}>
                        Löschen
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {items.length === 0 && <p className="muted">Keine Vorgänge.</p>}
      </div>
    </div>
  );
}

function userName(users: User[], userId: string | null): string | null {
  if (!userId) return null;
  return users.find((u) => u.id === userId)?.name ?? userId;
}

function saveZip(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `cch-export-${new Date().toISOString().slice(0, 10)}.zip`;
  a.click();
  URL.revokeObjectURL(url);
}
