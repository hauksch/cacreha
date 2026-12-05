import { useCallback, useEffect, useState } from "react";
import { api, type ExperimentDefinition, type User } from "../api.ts";
import { useAuth } from "../auth.tsx";

type Tab = "users" | "clients" | "config" | "experiments" | "queue" | "audit";

const TAB_LABELS: Array<{ key: Tab; label: string; adminOnly: boolean }> = [
  { key: "users", label: "Benutzer", adminOnly: true },
  { key: "clients", label: "Mandanten", adminOnly: true },
  { key: "config", label: "Konfiguration", adminOnly: true },
  { key: "experiments", label: "Experimente", adminOnly: false },
  { key: "queue", label: "Warteschlange", adminOnly: false },
  { key: "audit", label: "Audit", adminOnly: true },
];

interface DetailedUser {
  id: string;
  name: string;
  role: string;
  disabled: boolean;
  hasPassword: boolean;
  hasApiKey: boolean;
  created_at: string;
}

interface ClientRecord {
  id: string;
  clientno: string;
  name: string;
  settings: Record<string, unknown>;
}

interface EventCodeRow {
  code: string;
  label: string;
  category: string;
  sign: string | null;
}

interface ExperimentDef {
  id: string;
  name: string;
  status: string;
  trafficSplit: number;
  match?: { attachmentTypes?: string[] };
  variants: Array<{
    key: string;
    weight: number;
    promptPatch?: { prepend?: string; append?: string };
    model?: string;
  }>;
}

export function AdminPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const visibleTabs = TAB_LABELS.filter((t) => isAdmin || !t.adminOnly);
  const [tab, setTab] = useState<Tab>(visibleTabs[0]?.key ?? "queue");

  return (
    <div className="page">
      <div className="panel tabs">
        {visibleTabs.map((t) => (
          <button
            key={t.key}
            className={t.key === tab ? "primary" : ""}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "users" && <UsersTab />}
      {tab === "clients" && <ClientsTab />}
      {tab === "config" && <ConfigTab />}
      {tab === "experiments" && <ExperimentsTab />}
      {tab === "queue" && <QueueTab />}
      {tab === "audit" && <AuditTab />}
    </div>
  );
}

function UsersTab() {
  const [users, setUsers] = useState<DetailedUser[]>([]);
  const [newKey, setNewKey] = useState("");
  const [status, setStatus] = useState("");

  const refresh = useCallback(() => {
    api
      .usersDetailed()
      .then(setUsers)
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const patch = async (id: string, p: { role?: string; password?: string; disabled?: boolean }) => {
    try {
      await api.updateUser(id, p);
      setStatus("Gespeichert.");
      refresh();
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  const rotate = async (id: string) => {
    try {
      const result = await api.rotateApiKey(id);
      setNewKey(result.key);
      refresh();
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  return (
    <div className="panel">
      <h4>Benutzer</h4>
      <CreateUserForm
        onCreated={() => {
          setStatus("Benutzer angelegt.");
          refresh();
        }}
      />
      {status && <p className="kv">{status}</p>}
      {newKey && (
        <p className="findings">
          Neuer API-Key (nur jetzt sichtbar): <code>{newKey}</code>
        </p>
      )}
      <table className="list">
        <thead>
          <tr>
            <th>Name</th>
            <th>Rolle</th>
            <th>Status</th>
            <th>Auth</th>
            <th>Angelegt</th>
            <th>Aktionen</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u.id}>
              <td>{u.name}</td>
              <td>
                <select value={u.role} onChange={(e) => void patch(u.id, { role: e.target.value })}>
                  {["admin", "teamleader", "clerk", "system"].map((role) => (
                    <option key={role} value={role}>
                      {role}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                {u.disabled ? (
                  <span className="badge failed">deaktiviert</span>
                ) : (
                  <span className="badge">aktiv</span>
                )}
              </td>
              <td className="kv">
                {u.hasPassword ? "Passwort" : ""}
                {u.hasPassword && u.hasApiKey ? " + " : ""}
                {u.hasApiKey ? "API-Key" : ""}
              </td>
              <td className="kv">{new Date(u.created_at).toLocaleDateString("de-DE")}</td>
              <td className="right">
                <button
                  onClick={() => {
                    const password = window.prompt(`Neues Passwort für ${u.name}:`);
                    if (password) void patch(u.id, { password });
                  }}
                >
                  Passwort
                </button>
                {u.role === "system" && (
                  <button onClick={() => void rotate(u.id)}>API-Key rotieren</button>
                )}
                <button
                  className="danger"
                  onClick={() => void patch(u.id, { disabled: !u.disabled })}
                >
                  {u.disabled ? "Aktivieren" : "Deaktivieren"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CreateUserForm({ onCreated }: { onCreated: () => void }) {
  const [status, setStatus] = useState("");
  return (
    <form
      className="right wrap"
      style={{ marginBottom: 10 }}
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.target as HTMLFormElement);
        api
          .createUser(
            String(form.get("name")),
            String(form.get("role")),
            String(form.get("password") ?? ""),
          )
          .then(() => {
            (e.target as HTMLFormElement).reset();
            onCreated();
          })
          .catch((err: Error) => setStatus(err.message));
      }}
    >
      <input name="name" placeholder="Name" required />
      <select name="role">
        <option value="clerk">clerk</option>
        <option value="teamleader">teamleader</option>
        <option value="admin">admin</option>
        <option value="system">system (API)</option>
      </select>
      <input name="password" placeholder="Passwort" type="password" />
      <button className="primary" type="submit">
        Anlegen
      </button>
      {status && <span className="kv">{status}</span>}
    </form>
  );
}

function ClientsTab() {
  const [clients, setClients] = useState<ClientRecord[]>([]);
  const [editing, setEditing] = useState<ClientRecord | null>(null);

  const refresh = useCallback(() => {
    api
      .clients()
      .then(setClients)
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const save = (form: FormData, id?: string) => {
    const settingsRaw = String(form.get("settings") ?? "{}");
    let settings: Record<string, unknown> = {};
    try {
      settings = JSON.parse(settingsRaw) as Record<string, unknown>;
    } catch {
      alert("Settings müssen gültiges JSON sein.");
      return;
    }
    const call = id
      ? api.updateClient(id, {
          clientno: String(form.get("clientno")),
          name: String(form.get("name")),
          settings,
        })
      : api.createClient(String(form.get("clientno")), String(form.get("name")), settings);
    call
      .then(() => {
        setEditing(null);
        refresh();
      })
      .catch((err: Error) => alert(err.message));
  };

  return (
    <div className="panel">
      <h4>Mandanten („Gläubiger“)</h4>
      <form
        className="right wrap"
        style={{ marginBottom: 10 }}
        onSubmit={(e) => {
          e.preventDefault();
          save(new FormData(e.target as HTMLFormElement), editing?.id);
        }}
      >
        <input
          key={`c-${editing?.id ?? "new"}`}
          name="clientno"
          placeholder="Clientnr."
          defaultValue={editing?.clientno ?? ""}
          required
        />
        <input
          key={`n-${editing?.id ?? "new"}`}
          name="name"
          placeholder="Name"
          defaultValue={editing?.name ?? ""}
          required
        />
        <input
          key={`s-${editing?.id ?? "new"}`}
          name="settings"
          placeholder='Settings-JSON, z. B. {"crn_suffix":"774"}'
          defaultValue={editing ? JSON.stringify(editing.settings) : "{}"}
          style={{ minWidth: 260 }}
        />
        <button className="primary" type="submit">
          {editing ? "Aktualisieren" : "Anlegen"}
        </button>
        {editing && (
          <button
            type="button"
            onClick={() => {
              setEditing(null);
            }}
          >
            Abbrechen
          </button>
        )}
      </form>
      <table className="list">
        <thead>
          <tr>
            <th>Clientnr.</th>
            <th>Name</th>
            <th>Settings</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {clients.map((c) => (
            <tr key={c.id}>
              <td>{c.clientno}</td>
              <td>{c.name}</td>
              <td className="kv">{JSON.stringify(c.settings)}</td>
              <td className="right">
                <button onClick={() => setEditing(c)}>Bearbeiten</button>
                <button
                  className="danger"
                  onClick={() => {
                    if (window.confirm(`Mandant ${c.clientno} löschen?`)) {
                      api
                        .deleteClient(c.id)
                        .then(refresh)
                        .catch((err: Error) => alert(err.message));
                    }
                  }}
                >
                  Löschen
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {clients.length === 0 && <p className="muted">Keine Mandanten.</p>}
    </div>
  );
}

function ConfigTab() {
  const [retentionDays, setRetentionDays] = useState<number>(14);
  const [codes, setCodes] = useState<EventCodeRow[]>([]);
  const [status, setStatus] = useState("");

  const refresh = useCallback(() => {
    api
      .getConfig()
      .then((cfg) => {
        setRetentionDays(cfg.retentionDays);
        setCodes(cfg.eventCodes);
      })
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const saveRetention = () => {
    api
      .patchConfig({ retentionDays })
      .then(() => setStatus("Aufbewahrung gespeichert."))
      .catch((err: Error) => setStatus(err.message));
  };

  const saveCodes = () => {
    fetch("/api/v1/config/event-codes", {
      method: "POST",
      headers: { "content-type": "application/json", "x-cch-request": "1" },
      credentials: "same-origin",
      body: JSON.stringify(codes),
    })
      .then((r) =>
        r.ok
          ? setStatus("Ereigniscodes gespeichert.")
          : r.json().then((b) => setStatus((b as { error: string }).error)),
      )
      .catch((err: Error) => setStatus(err.message));
  };

  const updateRow = (index: number, field: keyof EventCodeRow, value: string) => {
    setCodes((prev) =>
      prev.map((row, i) =>
        i === index ? { ...row, [field]: field === "sign" ? value || null : value } : row,
      ),
    );
  };

  return (
    <div className="panel">
      <h4>Aufbewahrung</h4>
      <div className="right">
        <label className="kv">
          Tage nach Abschluss, bis Quelldateien/Chats/IFFs gelöscht werden:{" "}
          <input
            type="number"
            value={retentionDays}
            onChange={(e) => setRetentionDays(Number(e.target.value))}
            style={{ width: 80 }}
          />
        </label>
        <button className="primary" onClick={saveRetention}>
          Speichern
        </button>
      </div>
      {status && <p className="kv">{status}</p>}
      <h4 style={{ marginTop: 16 }}>Ereigniscodes (H/K/Z-Tabelle)</h4>
      <table className="list">
        <thead>
          <tr>
            <th>Code</th>
            <th>Bezeichnung</th>
            <th>Kategorie</th>
            <th>Vorzeichen</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {codes.map((row, i) => (
            <tr key={`${row.code}-${i}`}>
              <td>
                <input
                  value={row.code}
                  onChange={(e) => updateRow(i, "code", e.target.value)}
                  style={{ width: 70 }}
                />
              </td>
              <td>
                <input
                  value={row.label}
                  onChange={(e) => updateRow(i, "label", e.target.value)}
                  style={{ width: 260 }}
                />
              </td>
              <td>
                <select
                  value={row.category}
                  onChange={(e) => updateRow(i, "category", e.target.value)}
                >
                  <option value="principal">principal (H)</option>
                  <option value="cost">cost (K)</option>
                  <option value="payment_credit">payment_credit (Z)</option>
                </select>
              </td>
              <td>
                <select
                  value={row.sign ?? ""}
                  onChange={(e) => updateRow(i, "sign", e.target.value)}
                >
                  <option value="positive">positiv</option>
                  <option value="negative">negativ</option>
                  <option value="">beliebig</option>
                </select>
              </td>
              <td>
                <button
                  className="danger"
                  onClick={() => setCodes((prev) => prev.filter((_, j) => j !== i))}
                >
                  Entfernen
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="right" style={{ marginTop: 10 }}>
        <button
          onClick={() =>
            setCodes((prev) => [
              ...prev,
              { code: "", label: "", category: "cost", sign: "positive" },
            ])
          }
        >
          Zeile hinzufügen
        </button>
        <button className="primary" onClick={saveCodes}>
          Alle Codes speichern
        </button>
      </div>
    </div>
  );
}

function ExperimentsTab() {
  const [experiments, setExperiments] = useState<ExperimentDef[]>([]);
  const [jsonText, setJsonText] = useState("[]");
  const [status, setStatus] = useState("");

  const refresh = useCallback(() => {
    api
      .experiments()
      .then((defs) => {
        setExperiments(defs);
        setJsonText(JSON.stringify(defs, null, 2));
      })
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const setStatusFor = (id: string, newStatus: string) => {
    api
      .setExperimentStatus(id, newStatus)
      .then(refresh)
      .catch((err: Error) => alert(err.message));
  };

  const saveJson = () => {
    try {
      const parsed = JSON.parse(jsonText) as ExperimentDefinition[];
      api
        .setExperiments(parsed)
        .then(() => setStatus("Gespeichert."))
        .catch((err: Error) => setStatus(err.message));
    } catch (err) {
      setStatus(`Ungültiges JSON: ${String(err)}`);
    }
  };

  return (
    <div>
      <div className="panel">
        <h4>Experimente</h4>
        <table className="list">
          <thead>
            <tr>
              <th>ID</th>
              <th>Name</th>
              <th>Status</th>
              <th>Varianten</th>
              <th>Aktionen</th>
            </tr>
          </thead>
          <tbody>
            {experiments.map((e) => (
              <tr key={e.id}>
                <td className="kv">{e.id}</td>
                <td>{e.name}</td>
                <td>
                  <span className={`badge ${e.status === "active" ? "ready_for_export" : ""}`}>
                    {e.status}
                  </span>
                </td>
                <td className="kv">{e.variants.map((v) => `${v.key} (${v.weight})`).join(", ")}</td>
                <td className="right">
                  {["active", "paused", "done"].map((s) => (
                    <button key={s} disabled={e.status === s} onClick={() => setStatusFor(e.id, s)}>
                      {s}
                    </button>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="kv">
          Auswertung unter <strong>Auswertung</strong> im Hauptmenü.
        </p>
      </div>
      <div className="panel">
        <h4>Definitionen (JSON)</h4>
        <textarea
          style={{ width: "100%", minHeight: 220 }}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
          spellCheck={false}
        />
        <div className="right" style={{ marginTop: 8 }}>
          <button className="primary" onClick={saveJson}>
            Speichern
          </button>
          <span className="kv">{status}</span>
        </div>
      </div>
    </div>
  );
}

function QueueTab() {
  const [jobs, setJobs] = useState<
    Array<{
      id: string;
      kind: string;
      status: string;
      created_at: string;
      finished_at: string | null;
      error: string | null;
    }>
  >([]);

  useEffect(() => {
    const load = () =>
      api
        .queueJobs()
        .then(setJobs)
        .catch(() => {});
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="panel">
      <h4>Warteschlange (Batch-Läufe)</h4>
      <table className="list">
        <thead>
          <tr>
            <th>Job</th>
            <th>Art</th>
            <th>Status</th>
            <th>Eingereicht</th>
            <th>Fertig</th>
            <th>Fehler</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id}>
              <td className="kv">{job.id}</td>
              <td>{job.kind}</td>
              <td>
                <span
                  className={`badge ${job.status === "done" ? "ready_for_export" : job.status === "failed" ? "failed" : ""}`}
                >
                  {job.status}
                </span>
              </td>
              <td className="kv">{new Date(job.created_at).toLocaleString("de-DE")}</td>
              <td className="kv">
                {job.finished_at ? new Date(job.finished_at).toLocaleString("de-DE") : "—"}
              </td>
              <td className="kv">{job.error ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {jobs.length === 0 && <p className="muted">Keine Jobs.</p>}
    </div>
  );
}

function AuditTab() {
  const [audit, setAudit] = useState<
    Array<{ actor_id: string; action: string; target: string; detail: string; created_at: string }>
  >([]);

  useEffect(() => {
    api
      .audit()
      .then(setAudit)
      .catch(() => {});
  }, []);

  return (
    <div className="panel">
      <h4>Audit-Log (letzte 500)</h4>
      <table className="list">
        <thead>
          <tr>
            <th>Zeit</th>
            <th>Akteur</th>
            <th>Aktion</th>
            <th>Ziel</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {audit.map((entry, i) => (
            <tr key={i}>
              <td className="kv">{new Date(entry.created_at).toLocaleString("de-DE")}</td>
              <td className="kv">{entry.actor_id}</td>
              <td>{entry.action}</td>
              <td className="kv">{entry.target}</td>
              <td className="kv">{entry.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
