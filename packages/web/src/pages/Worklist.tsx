import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type User, type WorkItem } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { ItemDetail } from "./ItemDetail.tsx";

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

const STARTABLE = new Set(["new", "preparsed", "awaiting_user", "failed", "cancelled"]);

export function WorklistPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("item");
  const [items, setItems] = useState<WorkItem[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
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

  // Drop checked ids that no longer exist.
  useEffect(() => {
    setChecked((prev) => {
      const ids = new Set(items.map((i) => i.id));
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [items]);

  const toggle = (id: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setChecked((prev) =>
      prev.size === items.length ? new Set() : new Set(items.map((i) => i.id)),
    );
  };

  const openItem = (id: string) =>
    setSearchParams(id === selectedId ? {} : { item: id }, { replace: true });

  const withBusy = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await fn();
      refresh();
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectedItems = items.filter((i) => checked.has(i.id));
  const allSelectedUnassigned =
    selectedItems.length > 0 && selectedItems.every((i) => i.assigned_user_id === null);

  const bulkAssign = (userId: string | null) =>
    withBusy(async () => {
      await Promise.all(selectedItems.map((i) => api.assign(i.id, userId)));
      setChecked(new Set());
    });

  const bulkDelete = () => {
    if (
      !window.confirm(
        `${selectedItems.length} Vorgang/Vorgänge wirklich löschen? Quelldateien werden entfernt.`,
      )
    )
      return;
    withBusy(async () => {
      await Promise.all(
        selectedItems.filter((i) => i.assigned_user_id === null).map((i) => api.deleteItem(i.id)),
      );
      setChecked(new Set());
      if (selectedId && selectedItems.some((i) => i.id === selectedId))
        setSearchParams({}, { replace: true });
    });
  };

  const startable = (item: WorkItem) =>
    STARTABLE.has(item.status) && (isLeader || item.assigned_user_id === user?.id);

  const startRun = (id: string) =>
    api.startRun(id).catch((err: Error) => {
      if (!err.message.includes("already active")) alert(err.message);
    });

  const bulkStart = () =>
    withBusy(() => Promise.all(selectedItems.filter(startable).map((i) => startRun(i.id))));

  const mineStartable = items.filter(
    (i) => i.assigned_user_id === user?.id && STARTABLE.has(i.status),
  ).length;

  const startAllMine = () => {
    const mine = items.filter((i) => i.assigned_user_id === user?.id && STARTABLE.has(i.status));
    if (mine.length === 0) return;
    withBusy(() => Promise.all(mine.map((i) => startRun(i.id))));
  };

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

  return (
    <div className="split-layout">
      <div className="list-pane">
        <div className="panel right wrap">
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
          <button
            className="primary"
            onClick={() => fileInput.current?.click()}
            disabled={uploading}
          >
            {uploading ? "Lädt hoch…" : "Upload"}
          </button>
          <button
            onClick={startAllMine}
            disabled={busy || mineStartable === 0}
            title="Agent für alle eigenen startbaren Vorgänge starten"
          >
            Meine starten ({mineStartable})
          </button>
          <button
            onClick={() =>
              api
                .exportZip(true)
                .then((res) => res.blob())
                .then(saveZip)
            }
          >
            Export ZIP
          </button>
        </div>

        {checked.size > 0 && (
          <div className="panel bulkbar">
            <strong>{checked.size} ausgewählt</strong>
            {isLeader && (
              <>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    if (e.target.value === "__none__") {
                      void bulkAssign(null);
                    } else if (e.target.value !== "") {
                      void bulkAssign(e.target.value);
                    }
                    e.target.value = "";
                  }}
                >
                  <option value="">Zuweisen…</option>
                  <option value="__none__">─ Zuweisung lösen</option>
                  {users
                    .filter((u) => u.role === "clerk" || u.role === "teamleader")
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </select>
                <button disabled={busy} onClick={() => bulkAssign(null)}>
                  Zuweisung lösen
                </button>
              </>
            )}
            <button
              className="danger"
              disabled={busy || !allSelectedUnassigned}
              onClick={bulkDelete}
              title={
                allSelectedUnassigned
                  ? ""
                  : "Löschen ist nur für nicht zugewiesene Vorgänge möglich"
              }
            >
              Löschen
            </button>
            <button
              className="primary"
              disabled={busy || !selectedItems.some(startable)}
              onClick={bulkStart}
            >
              Agenten starten
            </button>
            <button onClick={() => setChecked(new Set())}>Abwählen</button>
          </div>
        )}

        <div className="panel list-panel">
          <table className="list">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={items.length > 0 && checked.size === items.length}
                    onChange={toggleAll}
                  />
                </th>
                <th>Vorgang</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  className={item.id === selectedId ? "selected" : ""}
                  onClick={() => openItem(item.id)}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={checked.has(item.id)}
                      onChange={() => toggle(item.id)}
                    />
                  </td>
                  <td>
                    <div className="item-title">{item.title}</div>
                    <div className="kv">
                      {new Date(item.created_at).toLocaleString("de-DE")} ·{" "}
                      {userName(users, item.assigned_user_id) ?? "nicht zugewiesen"}
                    </div>
                  </td>
                  <td>
                    <span className={`badge ${item.status}`}>
                      {STATUS_LABELS[item.status] ?? item.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length === 0 && <p className="muted">Keine Vorgänge.</p>}
        </div>
      </div>

      <div className="detail-host">
        {selectedId ? (
          <ItemDetail
            itemId={selectedId}
            onClose={() => setSearchParams({}, { replace: true })}
            onChanged={refresh}
          />
        ) : (
          <div className="panel empty-detail">
            <p className="muted">Vorgang aus der Liste wählen — der Chat öffnet hier.</p>
          </div>
        )}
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
