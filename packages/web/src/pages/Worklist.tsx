import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type User, type WorkItem } from "../api.ts";
import { useAuth } from "../auth.tsx";
import { ConfirmDialog, PromptDialog } from "../components/Dialog.tsx";
import { showToast } from "../components/Toast.tsx";
import { ItemWorkspace } from "./ItemWorkspace.tsx";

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

const STARTABLE = new Set([
  "new",
  "preparsed",
  "awaiting_user",
  "awaiting_signoff",
  "ready_for_export",
  "failed",
  "cancelled",
]);

/** Coarse worklist groups instead of the ten raw statuses. */
const GROUPS: Array<{ key: string; label: string }> = [
  { key: "all", label: "Alle" },
  { key: "unassigned", label: "Nicht zugewiesen" },
  { key: "work", label: "In Bearbeitung" },
  { key: "review", label: "Prüfung nötig" },
  { key: "ready", label: "Exportbereit" },
];

const WORK_STATUSES = new Set([
  "new",
  "preparsed",
  "queued",
  "running",
  "awaiting_user",
  "failed",
  "cancelled",
]);

function inGroup(item: WorkItem, group: string): boolean {
  switch (group) {
    case "unassigned":
      return item.assigned_user_id === null;
    case "work":
      return WORK_STATUSES.has(item.status);
    case "review":
      return item.status === "awaiting_signoff";
    case "ready":
      return item.status === "ready_for_export";
    default:
      return true;
  }
}

export function WorklistPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedId = searchParams.get("item");
  const [items, setItems] = useState<WorkItem[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [groupFilter, setGroupFilter] = useState("all");
  const [titleFilter, setTitleFilter] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const isLeader = user?.role === "teamleader" || user?.role === "admin";

  const refresh = useCallback(() => {
    api
      .items({})
      .then(setItems)
      .catch(() => setItems([]));
  }, []);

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

  // Focus returns to the row button of the last opened item on close.
  const lastOpenedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId && lastOpenedRef.current) {
      document.getElementById(`open-item-${lastOpenedRef.current}`)?.focus();
      lastOpenedRef.current = null;
    }
  }, [selectedId]);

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
      prev.size === visibleItems.length && visibleItems.length > 0
        ? new Set()
        : new Set(visibleItems.map((i) => i.id)),
    );
  };

  const openItem = (id: string) => {
    lastOpenedRef.current = id;
    setSearchParams(id === selectedId ? {} : { item: id }, { replace: true });
  };

  const withBusy = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await fn();
      refresh();
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const selectedItems = items.filter((i) => checked.has(i.id) && inGroup(i, groupFilter));
  const visibleItems = items.filter(
    (i) =>
      inGroup(i, groupFilter) &&
      (titleFilter.trim() === "" ||
        i.title.toLowerCase().includes(titleFilter.trim().toLowerCase())),
  );
  const allSelectedUnassigned =
    selectedItems.length > 0 && selectedItems.every((i) => i.assigned_user_id === null);

  const bulkAssign = (userId: string | null) =>
    withBusy(async () => {
      await Promise.all(selectedItems.map((i) => api.assign(i.id, userId)));
      setChecked(new Set());
    });

  const bulkDelete = () => setConfirmDelete(true);

  const doBulkDelete = () => {
    setConfirmDelete(false);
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
      if (!err.message.includes("already active")) showToast(err.message);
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
    for (const file of files) form.append("file", file);
    api
      .upload(form)
      .then(() => refresh())
      .finally(() => {
        setUploading(false);
        if (fileInput.current) fileInput.current.value = "";
      });
  };

  // Manual creation: an empty Vorgang with a name, documents appended later.
  const [createOpen, setCreateOpen] = useState(false);
  const createEmpty = (title: string) => {
    const name = title.trim();
    if (!name) return;
    api
      .createEmptyItem(name)
      .then((item) => {
        setCreateOpen(false);
        refresh();
        openItem(item.id);
      })
      .catch((err: Error) => showToast(err.message));
  };

  return (
    <div className="split-layout">
      <div className="pane list-pane">
        <div className="pane-header">
          <strong>Vorgänge</strong>
          <span className="badge">{items.length}</span>
          <span className="spacer" style={{ flex: 1 }} />
          <input
            ref={fileInput}
            type="file"
            multiple
            onChange={(e) => upload(e.target.files)}
            style={{ display: "none" }}
          />
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            title="Leeren Vorgang manuell anlegen"
          >
            Neu
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => fileInput.current?.click()}
            disabled={uploading}
          >
            {uploading ? "Lädt hoch…" : "+ Upload"}
          </button>
        </div>

        <div className="list-toolbar">
          <input
            type="search"
            placeholder="Titel durchsuchen…"
            value={titleFilter}
            onChange={(e) => setTitleFilter(e.target.value)}
            style={{ flex: "1 1 100%", minWidth: 0, padding: "4px 8px", fontSize: 13 }}
          />
          <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
            {GROUPS.map((g) => (
              <option key={g.key} value={g.key}>
                {g.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={startAllMine}
            disabled={busy || mineStartable === 0}
            title="Agent für alle eigenen startbaren Vorgänge starten"
          >
            Meine starten ({mineStartable})
          </button>
          <button
            type="button"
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
          <div className="bulkbar">
            <strong>{checked.size} ausgewählt</strong>
            {isLeader && (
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
            )}
            <button
              type="button"
              className="primary"
              disabled={busy || !selectedItems.some(startable)}
              onClick={bulkStart}
            >
              Starten
            </button>
            <button
              type="button"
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
            <span className="spacer" style={{ flex: 1 }} />
            <button type="button" onClick={() => setChecked(new Set())} title="Auswahl aufheben">
              ✕
            </button>
          </div>
        )}

        <div className="list-body">
          <table className="list">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={
                      visibleItems.length > 0 && visibleItems.every((i) => checked.has(i.id))
                    }
                    onChange={toggleAll}
                  />
                </th>
                <th>Vorgang</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map((item) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: full-row click is a mouse convenience; the accessible path is the title button
                // biome-ignore lint/a11y/noStaticElementInteractions: same — keyboard users activate the title button
                <tr
                  key={item.id}
                  className={item.id === selectedId ? "selected" : ""}
                  aria-current={item.id === selectedId ? "true" : undefined}
                  onClick={() => openItem(item.id)}
                >
                  <td>
                    <input
                      type="checkbox"
                      checked={checked.has(item.id)}
                      onChange={() => toggle(item.id)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      id={`open-item-${item.id}`}
                      className="item-open"
                      onClick={() => openItem(item.id)}
                    >
                      <span className="item-title">{item.title}</span>
                      <span className="kv">
                        {new Date(item.created_at).toLocaleString("de-DE")} ·{" "}
                        {userName(users, item.assigned_user_id) ?? "nicht zugewiesen"}
                      </span>
                    </button>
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
          {visibleItems.length === 0 && (
            <p className="muted" style={{ padding: 12 }}>
              Keine Vorgänge in dieser Ansicht.
            </p>
          )}
        </div>

        <PromptDialog
          open={createOpen}
          title="Neuer Vorgang"
          label="Bezeichnung"
          placeholder="z. B. Nachtrag AZ 4711 — Rechnung März"
          submitLabel="Anlegen"
          onSubmit={createEmpty}
          onCancel={() => setCreateOpen(false)}
        />
      </div>

      <div className="detail-host">
        {selectedId ? (
          <ItemWorkspace
            itemId={selectedId}
            onClose={() => setSearchParams({}, { replace: true })}
            onChanged={refresh}
          />
        ) : (
          <div className="empty-detail">
            <p className="muted">
              Vorgang aus der Liste wählen
              <br />
              Chat und Dokumentvorschau öffnen hier.
            </p>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Vorgänge löschen"
        message={`${selectedItems.length} Vorgang/Vorgänge wirklich löschen? Quelldateien werden entfernt.`}
        confirmLabel="Löschen"
        danger
        onConfirm={doBulkDelete}
        onCancel={() => setConfirmDelete(false)}
      />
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
