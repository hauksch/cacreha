import { useCallback, useEffect, useState } from "react";
import {
  type AdapterTestResult,
  api,
  type ExperimentDefinition,
  type ExportAdapterConfig,
  type User,
} from "../api.ts";
import { useAuth } from "../auth.tsx";
import { ConfirmDialog, PromptDialog } from "../components/Dialog.tsx";
import { showToast } from "../components/Toast.tsx";

type Tab =
  | "users"
  | "clients"
  | "config"
  | "settings"
  | "export"
  | "experiments"
  | "queue"
  | "audit";

const TAB_LABELS: Array<{ key: Tab; label: string; adminOnly: boolean }> = [
  { key: "users", label: "Benutzer", adminOnly: true },
  { key: "clients", label: "Mandanten", adminOnly: true },
  { key: "config", label: "Konfiguration", adminOnly: true },
  { key: "settings", label: "Einstellungen (KI & API)", adminOnly: true },
  { key: "export", label: "Export-Format", adminOnly: true },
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

export function AdminPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const visibleTabs = TAB_LABELS.filter((t) => isAdmin || !t.adminOnly);
  const [tab, setTab] = useState<Tab>(visibleTabs[0]?.key ?? "queue");

  return (
    <div className="page">
      <div className="panel tabs" role="tablist" aria-label="Verwaltungsbereiche">
        {visibleTabs.map((t) => (
          <button
            type="button"
            key={t.key}
            role="tab"
            aria-selected={t.key === tab}
            tabIndex={t.key === tab ? 0 : -1}
            className={t.key === tab ? "primary" : ""}
            onClick={() => setTab(t.key)}
            onKeyDown={(e) => {
              const index = visibleTabs.findIndex((v) => v.key === tab);
              const dir = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              if (dir === 0) return;
              e.preventDefault();
              const next = visibleTabs[(index + dir + visibleTabs.length) % visibleTabs.length];
              if (!next) return;
              setTab(next.key);
              document.getElementById(`admin-tab-${next.key}`)?.focus();
            }}
            id={`admin-tab-${t.key}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "users" && <UsersTab />}
      {tab === "clients" && <ClientsTab />}
      {tab === "config" && <ConfigTab />}
      {tab === "settings" && isAdmin && <SettingsTab />}
      {tab === "export" && isAdmin && <ExportTab />}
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
  const [passwordFor, setPasswordFor] = useState<{ userId: string; name: string } | null>(null);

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
                  type="button"
                  onClick={() => setPasswordFor({ userId: u.id, name: u.name })}
                >
                  Passwort
                </button>
                {u.role === "system" && (
                  <button type="button" onClick={() => void rotate(u.id)}>
                    API-Key rotieren
                  </button>
                )}
                <button
                  type="button"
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

      <PromptDialog
        open={passwordFor !== null}
        title={`Neues Passwort für ${passwordFor?.name ?? ""}`}
        label="Passwort"
        placeholder="mindestens 8 Zeichen"
        onSubmit={(password) => {
          if (passwordFor) void patch(passwordFor.userId, { password });
          setPasswordFor(null);
        }}
        onCancel={() => setPasswordFor(null)}
      />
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
  const [confirmDeleteClient, setConfirmDeleteClient] = useState<{
    id: string;
    clientno: string;
  } | null>(null);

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
      showToast("Settings müssen gültiges JSON sein.");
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
      .catch((err: Error) => showToast(err.message));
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
                <button type="button" onClick={() => setEditing(c)}>
                  Bearbeiten
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => setConfirmDeleteClient({ id: c.id, clientno: c.clientno })}
                >
                  Löschen
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {clients.length === 0 && <p className="muted">Keine Mandanten.</p>}

      <ConfirmDialog
        open={confirmDeleteClient !== null}
        title="Mandant löschen"
        message={`Mandant ${confirmDeleteClient?.clientno ?? ""} wirklich löschen?`}
        confirmLabel="Löschen"
        danger
        onConfirm={() => {
          if (confirmDeleteClient)
            api
              .deleteClient(confirmDeleteClient.id)
              .then(refresh)
              .catch((err: Error) => showToast(err.message));
          setConfirmDeleteClient(null);
        }}
        onCancel={() => setConfirmDeleteClient(null)}
      />
    </div>
  );
}

function ConfigTab() {
  const [retentionDays, setRetentionDays] = useState<number>(14);
  const [codes, setCodes] = useState<EventCodeRow[]>([]);
  const [status, setStatus] = useState("");
  const [hints, setHints] = useState<{ casePattern: string; clientPattern: string }>({
    casePattern: "",
    clientPattern: "",
  });

  const refresh = useCallback(() => {
    api
      .getConfig()
      .then((cfg) => {
        setRetentionDays(cfg.retentionDays);
        setCodes(cfg.eventCodes);
      })
      .catch(() => {});
    api
      .getNumberHints()
      .then(setHints)
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const saveHints = () => {
    api
      .setNumberHints({ casePattern: hints.casePattern, clientPattern: hints.clientPattern })
      .then((next) => {
        setHints(next);
        setStatus("Nummern-Muster gespeichert — gilt für neu gestartete Runs.");
      })
      .catch((err: Error) => setStatus(err.message));
  };

  const saveRetention = () => {
    api
      .patchConfig({ retentionDays })
      .then(() => setStatus("Aufbewahrung gespeichert."))
      .catch((err: Error) => setStatus(err.message));
  };

  const saveCodes = () => {
    api
      .saveEventCodes(codes)
      .then(() => setStatus("Ereigniscodes gespeichert."))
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
        <button type="button" className="primary" onClick={saveRetention}>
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
            // biome-ignore lint/suspicious/noArrayIndexKey: editierbare Zeilen ohne Datenidentität (neue Zeilen haben leeren Code)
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
                  type="button"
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
          type="button"
          onClick={() =>
            setCodes((prev) => [
              ...prev,
              { code: "", label: "", category: "cost", sign: "positive" },
            ])
          }
        >
          Zeile hinzufügen
        </button>
        <button type="button" className="primary" onClick={saveCodes}>
          Alle Codes speichern
        </button>
      </div>

      <h4 style={{ marginTop: 20 }}>Nummern-Muster (Agent-Hinweise)</h4>
      <p className="kv">
        Reguläre Ausdrücke, die dem Agent als Zuordnungshilfe in den System-Prompt injiziert werden
        — Hinweise, keine harten Regeln. Aktenzeichen: 10 Ziffern, Jahreszahl-Präfix (aktuelles Jahr
        „26“, frühere Jahrgänge möglich), Ende „111“. Mandantennummern beginnen mit „111“. Zahlungen
        ohne erkennbares Aktenzeichen meldet der Agent als mögliche Nachmeldung und fragt nach dem
        Aktenzeichen.
      </p>
      <div className="right wrap">
        <label className="kv">
          Aktenzeichen-Muster:
          <input
            value={hints.casePattern}
            onChange={(e) => setHints({ ...hints, casePattern: e.target.value })}
            style={{ width: 280, fontFamily: "monospace" }}
          />
        </label>
        <label className="kv">
          Mandanten-Muster:
          <input
            value={hints.clientPattern}
            onChange={(e) => setHints({ ...hints, clientPattern: e.target.value })}
            style={{ width: 280, fontFamily: "monospace" }}
          />
        </label>
        <button type="button" className="primary" onClick={saveHints}>
          Speichern
        </button>
      </div>
    </div>
  );
}

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function SettingsTab() {
  const [ai, setAi] = useState({
    provider: "",
    model: "",
    thinkingLevel: "medium",
    baseUrls: {} as Record<string, string>,
  });
  const [newBaseUrlProvider, setNewBaseUrlProvider] = useState("");
  const [newBaseUrl, setNewBaseUrl] = useState("");
  const [systemUsers, setSystemUsers] = useState<User[]>([]);
  const [newKey, setNewKey] = useState("");
  const [status, setStatus] = useState("");
  const [transcription, setTranscription] = useState<{
    apiStyle: "anthropic" | "openai";
    model: string;
    baseUrl: string;
    apiKeyEnv: string;
    promptDefault: string;
    maxChars: number;
  }>({
    apiStyle: "openai",
    model: "",
    baseUrl: "",
    apiKeyEnv: "",
    promptDefault: "",
    maxChars: 20000,
  });
  const [extraction, setExtraction] = useState<{ ocr: boolean; ai: boolean }>({
    ocr: true,
    ai: false,
  });
  const [extractionStatus, setExtractionStatus] = useState("");

  const refresh = useCallback(() => {
    api
      .getAiConfig()
      .then(setAi)
      .catch(() => {});
    api
      .getTranscription()
      .then(setTranscription)
      .catch(() => {});
    api
      .getExtraction()
      .then(setExtraction)
      .catch(() => {});
    api
      .usersDetailed()
      .then((users) => setSystemUsers(users.filter((u) => u.role === "system" && !u.disabled)))
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const saveAi = () => {
    api
      .patchAiConfig(ai)
      .then((next) => {
        setAi(next);
        setStatus("KI-Einstellungen gespeichert — gilt für neu gestartete Runs.");
      })
      .catch((err: Error) => setStatus(err.message));
  };

  const rotateKey = async (id: string, name: string) => {
    try {
      const result = await api.rotateApiKey(id);
      setNewKey(`API-Key für ${name} (nur jetzt sichtbar): ${result.key}`);
    } catch (err) {
      setStatus((err as Error).message);
    }
  };

  const saveTranscription = () => {
    api
      .patchTranscription(transcription)
      .then((next) => {
        setTranscription(next);
        setExtractionStatus(
          "KI-Transkription gespeichert — gilt für neu gestartete Runs und Aufrufe.",
        );
      })
      .catch((err: Error) => setExtractionStatus(err.message));
  };

  const saveExtraction = (patch: { ocr?: boolean; ai?: boolean }) => {
    api
      .patchExtraction(patch)
      .then((next) => {
        setExtraction(next);
        setExtractionStatus(
          `Extraktion gespeichert — OCR: ${next.ocr ? "an" : "aus"}, KI-Transkription: ${next.ai ? "an" : "aus"} (beide an = der Agent wählt pro Dokument).`,
        );
      })
      .catch((err: Error) => setExtractionStatus(err.message));
  };

  return (
    <div>
      <div className="panel">
        <h4>KI (LLM-Backend)</h4>
        <p className="kv">
          Gilt für neu gestartete Runs. API-Schlüssel des Providers kommen aus den
          Umgebungsvariablen des Servers (z. B. ANTHROPIC_API_KEY).
        </p>
        <div className="right wrap">
          <label className="kv">
            Provider:
            <input
              value={ai.provider}
              onChange={(e) => setAi({ ...ai, provider: e.target.value })}
              style={{ width: 160 }}
            />
          </label>
          <label className="kv">
            Modell-ID:
            <input
              value={ai.model}
              onChange={(e) => setAi({ ...ai, model: e.target.value })}
              style={{ width: 260 }}
            />
          </label>
          <label className="kv">
            Thinking:
            <select
              value={ai.thinkingLevel}
              onChange={(e) => setAi({ ...ai, thinkingLevel: e.target.value })}
            >
              {THINKING_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="primary" onClick={saveAi}>
            Speichern
          </button>
        </div>
        <h4 style={{ marginTop: 14 }}>Base-URL-Overrides (Proxy/Gateway)</h4>
        <table className="list">
          <thead>
            <tr>
              <th>Provider</th>
              <th>Base-URL</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(ai.baseUrls).map(([provider, url]) => (
              <tr key={provider}>
                <td>{provider}</td>
                <td>
                  <input
                    value={url}
                    style={{ width: "100%" }}
                    onChange={(e) =>
                      setAi({ ...ai, baseUrls: { ...ai.baseUrls, [provider]: e.target.value } })
                    }
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      const next = { ...ai.baseUrls };
                      delete next[provider];
                      setAi({ ...ai, baseUrls: next });
                    }}
                  >
                    Entfernen
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="right wrap" style={{ marginTop: 8 }}>
          <input
            placeholder="Provider"
            value={newBaseUrlProvider}
            onChange={(e) => setNewBaseUrlProvider(e.target.value)}
          />
          <input
            placeholder="Base-URL"
            value={newBaseUrl}
            onChange={(e) => setNewBaseUrl(e.target.value)}
            style={{ minWidth: 280 }}
          />
          <button
            type="button"
            onClick={() => {
              if (!newBaseUrlProvider) return;
              setAi({ ...ai, baseUrls: { ...ai.baseUrls, [newBaseUrlProvider]: newBaseUrl } });
              setNewBaseUrlProvider("");
              setNewBaseUrl("");
            }}
          >
            Hinzufügen
          </button>
        </div>
        <div className="right" style={{ marginTop: 8 }}>
          <button type="button" className="primary" onClick={saveAi}>
            Alles speichern
          </button>
          {status && <span className="kv">{status}</span>}
        </div>
      </div>

      <div className="panel">
        <h4>Dokument-Erkennung (Scans &amp; Bilder)</h4>
        <p className="kv">
          Legt fest, welche Wege der Agent zum Lesen von Bilddokumenten bekommt — beide Wege an
          bedeutet: der Agent wählt pro Dokument. Die KI-Transkription sendet das Bild an den hier
          konfigurierten Endpunkt; der API-Key kommt ausschließlich aus der genannten
          Umgebungsvariablen und wird nie gespeichert.
        </p>
        <div className="right wrap">
          <label className="kv">
            Lokales OCR:
            <input
              type="checkbox"
              checked={extraction.ocr}
              onChange={(e) => saveExtraction({ ocr: e.target.checked })}
            />
          </label>
          <label className="kv">
            KI-Transkription:
            <input
              type="checkbox"
              checked={extraction.ai}
              onChange={(e) => saveExtraction({ ai: e.target.checked })}
            />
          </label>
        </div>
        <h4 style={{ marginTop: 14 }}>Transkriptions-Endpunkt</h4>
        <div className="right wrap">
          <label className="kv">
            API-Stil:
            <select
              value={transcription.apiStyle}
              onChange={(e) =>
                setTranscription({
                  ...transcription,
                  apiStyle: e.target.value as "anthropic" | "openai",
                })
              }
            >
              <option value="openai">OpenAI (Chat Completions)</option>
              <option value="anthropic">Anthropic (Messages)</option>
            </select>
          </label>
          <label className="kv">
            Modell:
            <input
              value={transcription.model}
              onChange={(e) => setTranscription({ ...transcription, model: e.target.value })}
              style={{ width: 220 }}
            />
          </label>
          <label className="kv">
            Base-URL (leer = Standard des Stils):
            <input
              value={transcription.baseUrl}
              onChange={(e) => setTranscription({ ...transcription, baseUrl: e.target.value })}
              style={{ width: 280 }}
            />
          </label>
          <label className="kv">
            API-Key-Umgebungsvariable:
            <input
              value={transcription.apiKeyEnv}
              onChange={(e) => setTranscription({ ...transcription, apiKeyEnv: e.target.value })}
              placeholder="z. B. ZAI_API_KEY"
              style={{ width: 200 }}
            />
          </label>
        </div>
        <label className="kv" style={{ display: "block", marginTop: 8 }}>
          Standard-Aufgabe (wenn der Agent keine angibt):
          <textarea
            style={{ width: "100%", minHeight: 60 }}
            value={transcription.promptDefault}
            onChange={(e) => setTranscription({ ...transcription, promptDefault: e.target.value })}
          />
        </label>
        <div className="right" style={{ marginTop: 8 }}>
          <button type="button" className="primary" onClick={saveTranscription}>
            Speichern
          </button>
          {extractionStatus && <span className="kv">{extractionStatus}</span>}
        </div>
      </div>

      <div className="panel">
        <h4>API-Zugriff (Intake-Endpunkt für Mail-Fetcher)</h4>
        <p className="kv">
          POST /api/v1/items mit „Authorization: Bearer &lt;Key&gt;“ — Keys gelten pro
          system-Benutzer. Anlegen im Tab „Benutzer“ (Rolle system).
        </p>
        <ul className="filelist">
          {systemUsers.map((u) => (
            <li key={u.id}>
              <strong>{u.name}</strong> <span className="kv">(system)</span>
              <button type="button" onClick={() => void rotateKey(u.id, u.name)}>
                API-Key rotieren
              </button>
            </li>
          ))}
          {systemUsers.length === 0 && <li className="muted">Keine system-Benutzer vorhanden.</li>}
        </ul>
        {newKey && (
          <p className="findings">
            <code>{newKey}</code>
          </p>
        )}
      </div>
    </div>
  );
}

interface VariantDraft {
  key: string;
  weight: number;
  promptOverride: string;
  model: string;
  thinkingLevel: string;
}

interface ExperimentDraft {
  id: string;
  name: string;
  status: string;
  trafficSplit: number;
  attachmentTypes: string;
  variants: VariantDraft[];
}

function toDraft(def: ExperimentDefinition): ExperimentDraft {
  return {
    id: def.id,
    name: def.name,
    status: def.status,
    trafficSplit: def.trafficSplit,
    attachmentTypes: def.match?.attachmentTypes?.join(", ") ?? "",
    variants: def.variants.map((v) => ({
      key: v.key,
      weight: v.weight,
      promptOverride: v.promptPatch?.override ?? "",
      model: v.model ?? "",
      thinkingLevel: v.thinkingLevel ?? "medium",
    })),
  };
}

function fromDraft(draft: ExperimentDraft): ExperimentDefinition {
  return {
    id: draft.id,
    name: draft.name,
    status: draft.status as ExperimentDefinition["status"],
    trafficSplit: draft.trafficSplit,
    match: draft.attachmentTypes.trim()
      ? { attachmentTypes: draft.attachmentTypes.split(",").map((s) => s.trim()) }
      : undefined,
    variants: draft.variants.map((v) => ({
      key: v.key,
      weight: v.weight,
      ...(v.promptOverride.trim() ? { promptPatch: { override: v.promptOverride } } : {}),
      ...(v.model ? { model: v.model } : {}),
      ...(v.thinkingLevel ? { thinkingLevel: v.thinkingLevel } : {}),
    })),
  };
}

/** Shows the composed system prompt of a variant — the default prompt when no
    override is entered (fetched on demand so it never goes stale silently). */
function PromptPreview({ override }: { override: string }) {
  const [prompt, setPrompt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => {
    setBusy(true);
    api
      .promptPreview({ override })
      .then((r) => setPrompt(r.prompt))
      .catch((err: Error) => setPrompt(`Fehler: ${err.message}`))
      .finally(() => setBusy(false));
  };
  return (
    <details style={{ marginTop: 8 }}>
      <summary>Prompt-Vorschau (leerer Override = Standard-Prompt)</summary>
      {prompt === null ? (
        <button type="button" onClick={load} disabled={busy}>
          {busy ? "berechnet…" : "Vorschau berechnen"}
        </button>
      ) : (
        <div>
          <button type="button" onClick={load} disabled={busy}>
            Neu berechnen
          </button>
          <pre className="json" style={{ maxHeight: 420, overflow: "auto" }}>
            {prompt}
          </pre>
        </div>
      )}
    </details>
  );
}

const SAMPLE_ADAPTER_SCRIPT = `// Konvertiert ein IFF in das Importformat der Fachanwendung.
// Erwartet: function convert(iff) → XML-String oder { files: [{ name, content }] }
// Hilfsfunktionen: helpers.xmlEscape(text), helpers.sgDebtor(debtors) → SG-Hauptdebitor oder null
function convert(iff) {
  const esc = helpers.xmlEscape;
  const debtorXml = (d) => \`
    <debtor persontype="\${d.persontype}">
      <name first="\${esc(d.name.first_name)}" name1="\${esc(d.name.name1)}"/>
      <address street="\${esc(d.address.street)}" zip="\${esc(d.address.zip)}" city="\${esc(d.address.city)}" country="\${esc(d.address.country)}"/>
    </debtor>\`;
  const eventXml = (ev) =>
    \`    <event code="\${ev.code}" amount="\${ev.amount.toFixed(2)}" date="\${ev.date}"\${ev.voucher_no ? \` voucherNo="\${esc(ev.voucher_no)}"\` : ""}/>\`;
  const caseXml = (c, index) => {
    const main = c.debtors.length > 1 ? helpers.sgDebtor(c.debtors) : c.debtors[0];
    return \`
  <case index="\${index + 1}">
    <client clientNo="\${esc(c.clientno)}"/>\${
      c.existing_case_number ? \`<existingCaseNumber>\${esc(c.existing_case_number)}</existingCaseNumber>\` : ""
    }\${main ? debtorXml(main) : ""}
    <events>
\${c.events.map(eventXml).join("\n")}
    </events>
  </case>\`;
  };
  return \`<?xml version="1.0" encoding="UTF-8"?>
<caseExport version="1.0" workItemId="\${esc(iff.work_item_id)}">\${iff.cases.map(caseXml).join("")}
</caseExport>\`;
}`;

function ExportTab() {
  const [cfg, setCfg] = useState<ExportAdapterConfig | null>(null);
  const [name, setName] = useState("");
  const [script, setScript] = useState("");
  const [xsd, setXsd] = useState("");
  const [status, setStatus] = useState("");
  const [results, setResults] = useState<AdapterTestResult[] | null>(null);

  const refresh = useCallback(() => {
    api
      .getExportAdapter()
      .then((data) => {
        setCfg(data);
        setName(data.name ?? "");
        setScript(data.script ?? "");
        setXsd(data.xsd ?? "");
      })
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const readFile = (file: File, into: (text: string) => void) => {
    const reader = new FileReader();
    reader.onload = () => into(String(reader.result ?? ""));
    reader.readAsText(file);
  };

  const save = () => {
    setStatus("Speichere…");
    api
      .setExportAdapter({ name, script: script.trim() || null, xsd: xsd.trim() || null })
      .then((saved) => {
        setCfg(saved);
        setStatus(
          saved.script
            ? "Gespeichert — eigenes Konvertierungsskript ist ab jetzt aktiv."
            : "Gespeichert — kein Skript hinterlegt, Platzhalter-Adapter bleibt aktiv.",
        );
      })
      .catch((err: Error) => setStatus(err.message));
  };

  const runTests = () => {
    setStatus("Testsuite läuft…");
    setResults(null);
    api
      .testExportAdapter({ script: script.trim() || null, xsd: xsd.trim() || null })
      .then((r) => {
        setResults(r.results);
        setStatus(`${r.results.filter((x) => x.ok).length}/${r.results.length} Samples bestanden.`);
      })
      .catch((err: Error) => setStatus(err.message));
  };

  const activeLabel = cfg?.script
    ? `eigenes Skript${cfg.name ? ` (${cfg.name})` : ""}`
    : "Platzhalter-XML (kein Skript hinterlegt)";

  return (
    <div>
      <div className="panel">
        <h4>Konvertierung IFF → Importformat</h4>
        <p className="kv">
          Das Skript ist normales JavaScript und wird in einer isolierten Sandbox (5 s Zeitlimit,
          kein Netz, kein Dateizugriff) pro Fall ausgeführt. Erwartet wird eine{" "}
          <code>convert(iff)</code>-Funktion, die den XML-String oder{" "}
          <code>{"{ files: [{ name, content }] }"}</code> zurückgibt. Helfer:{" "}
          <code>helpers.xmlEscape(text)</code>, <code>helpers.sgDebtor(debtors)</code>. Die XSD
          prüft die erzeugten Dateien in der Testsuite. Ohne Skript bleibt der Platzhalter-Adapter
          aktiv.
        </p>
        <div className="right wrap">
          <span className="badge">Aktiv: {activeLabel}</span>
          <button type="button" onClick={() => setScript(SAMPLE_ADAPTER_SCRIPT)}>
            Beispielskript einfügen
          </button>
          <label className="kv">
            Skript laden (.js):
            <input
              type="file"
              accept=".js,.txt"
              onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0], setScript)}
            />
          </label>
          <label className="kv">
            XSD laden (.xsd/.xml):
            <input
              type="file"
              accept=".xsd,.xml"
              onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0], setXsd)}
            />
          </label>
          <button type="button" className="primary" onClick={save}>
            Speichern &amp; aktivieren
          </button>
          <button type="button" onClick={runTests}>
            Testsuite ausführen
          </button>
        </div>
        <label className="kv" style={{ display: "block", marginTop: 8 }}>
          Bezeichnung (erscheint im Export-Manifest):
          <input value={name} onChange={(e) => setName(e.target.value)} style={{ width: 320 }} />
        </label>
        <label className="kv" style={{ display: "block", marginTop: 8 }}>
          Konvertierungsskript:
          <textarea
            style={{ width: "100%", minHeight: 260, fontFamily: "monospace", fontSize: 12 }}
            value={script}
            onChange={(e) => setScript(e.target.value)}
            spellCheck={false}
            placeholder="function convert(iff) { … }"
          />
        </label>
        <label className="kv" style={{ display: "block", marginTop: 8 }}>
          XSD-Schema (leer = nur Wohlgeformtheit prüfen):
          <textarea
            style={{ width: "100%", minHeight: 140, fontFamily: "monospace", fontSize: 12 }}
            value={xsd}
            onChange={(e) => setXsd(e.target.value)}
            spellCheck={false}
            placeholder="<xs:schema xmlns:xs='http://www.w3.org/2001/XMLSchema'>…</xs:schema>"
          />
        </label>
        <p className="kv">{status}</p>
      </div>

      {results && (
        <div className="panel">
          <h4>Testsuite-Ergebnis</h4>
          <table className="list">
            <thead>
              <tr>
                <th>Sample</th>
                <th>Abgedeckt</th>
                <th>Ergebnis</th>
                <th>Dauer</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td className="kv">{r.description}</td>
                  <td>
                    {r.ok ? (
                      <span className="badge ready_for_export">bestanden</span>
                    ) : (
                      <span className="badge failed">fehlgeschlagen</span>
                    )}
                  </td>
                  <td className="kv">{(r.durationMs / 1000).toFixed(2)} s</td>
                  <td className="kv">
                    {r.convertError && <div className="error">Konvertierung: {r.convertError}</div>}
                    {r.xsdErrors.map((e) => (
                      <div key={e} className="error">
                        Validierung: {e}
                      </div>
                    ))}
                    {r.ok && !r.xsdErrors.length && <div>XML erzeugt: {r.xmlFiles.join(", ")}</div>}
                    <details>
                      <summary>XML-Vorschau &amp; Skript-Logs</summary>
                      <pre className="json" style={{ maxHeight: 280 }}>
                        {r.preview || "(keine Ausgabe)"}
                      </pre>
                      {r.logs.length > 0 && (
                        <pre className="json" style={{ maxHeight: 160 }}>
                          {r.logs.join("\n")}
                        </pre>
                      )}
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ExperimentsTab() {
  const [experiments, setExperiments] = useState<ExperimentDefinition[]>([]);
  const [drafts, setDrafts] = useState<ExperimentDraft[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [status, setStatus] = useState("");

  const refresh = useCallback(() => {
    api
      .experiments()
      .then((defs) => {
        setExperiments(defs);
        setDrafts(defs.map(toDraft));
      })
      .catch(() => {});
  }, []);
  useEffect(refresh, [refresh]);

  const selected = drafts.find((d) => d.id === selectedId);

  const save = () => {
    if (!selected) return;
    const definition = fromDraft(selected);
    const others = drafts.filter((d) => d.id !== selected.id).map(fromDraft);
    api
      .setExperiments([...others, definition])
      .then(() => {
        setStatus("Gespeichert.");
        refresh();
      })
      .catch((err: Error) => setStatus(err.message));
  };

  const setStatusFor = (id: string, newStatus: string) => {
    api
      .setExperimentStatus(id, newStatus)
      .then(refresh)
      .catch((err: Error) => showToast(err.message));
  };

  const [confirmDeleteExp, setConfirmDeleteExp] = useState<string | null>(null);
  const remove = (id: string) => setConfirmDeleteExp(id);

  const newExperiment = () => {
    const id = `exp-${Date.now()}`;
    api
      .setExperiments([
        ...experiments,
        {
          id,
          name: "Neues Experiment",
          status: "paused",
          trafficSplit: 1,
          variants: [
            { key: "control", weight: 50 },
            { key: "variante-b", weight: 50 },
          ],
        },
      ])
      .then(() => {
        setSelectedId(id);
        refresh();
      })
      .catch((err: Error) => showToast(err.message));
  };

  const patchVariant = (vi: number, patch: Partial<VariantDraft>): void => {
    setDrafts((prev) =>
      prev.map((d) =>
        d.id === selectedId
          ? { ...d, variants: d.variants.map((vv, i) => (i === vi ? { ...vv, ...patch } : vv)) }
          : d,
      ),
    );
  };

  const patchDraft = (patch: Partial<ExperimentDraft>): void => {
    setDrafts((prev) => prev.map((d) => (d.id === selectedId ? { ...d, ...patch } : d)));
  };

  return (
    <div>
      <div className="panel">
        <div className="right wrap">
          <h4 style={{ margin: 0 }}>Experimente</h4>
          <span className="spacer" style={{ flex: 1 }} />
          <button type="button" className="primary" onClick={newExperiment}>
            Neues Experiment
          </button>
        </div>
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
              // biome-ignore lint/a11y/useKeyWithClickEvents: row click is a mouse convenience; the accessible path is the name button
              // biome-ignore lint/a11y/noStaticElementInteractions: same — keyboard users activate the name button
              <tr
                key={e.id}
                className={e.id === selectedId ? "selected" : ""}
                aria-current={e.id === selectedId ? "true" : undefined}
                onClick={() => setSelectedId(e.id)}
              >
                <td className="kv">{e.id}</td>
                <td>
                  <button type="button" className="item-open" onClick={() => setSelectedId(e.id)}>
                    {e.name}
                  </button>
                </td>
                <td>
                  <span className={`badge ${e.status === "active" ? "ready_for_export" : ""}`}>
                    {e.status}
                  </span>
                </td>
                <td className="kv">{e.variants.map((v) => `${v.key} (${v.weight})`).join(", ")}</td>
                <td className="right">
                  {["active", "paused", "done"].map((s) => (
                    <button
                      type="button"
                      key={s}
                      disabled={e.status === s}
                      onClick={(ev) => {
                        // Row click must not re-select while acting on this experiment.
                        ev.stopPropagation();
                        setStatusFor(e.id, s);
                      }}
                    >
                      {s}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="danger"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      remove(e.id);
                    }}
                  >
                    Löschen
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="kv">
          Zuordnung zu Runs: pro Run deterministisch (Hash aus Experiment-ID + Run). Auswertung
          unter „Auswertung“.
        </p>
      </div>

      {selected && (
        <div className="panel">
          <h4>Experiment bearbeiten: {selected.id}</h4>
          <div className="right wrap">
            <label className="kv">
              Name:
              <input value={selected.name} onChange={(e) => patchDraft({ name: e.target.value })} />
            </label>
            <label className="kv">
              Traffic-Split (0–1):
              <input
                type="number"
                step="0.1"
                min="0"
                max="1"
                value={selected.trafficSplit}
                onChange={(e) => patchDraft({ trafficSplit: Number(e.target.value) })}
                style={{ width: 80 }}
              />
            </label>
            <label className="kv">
              Anwenden bei Dateitypen (leer = alle):
              <input
                value={selected.attachmentTypes}
                onChange={(e) => patchDraft({ attachmentTypes: e.target.value })}
                placeholder="pdf, eml"
              />
            </label>
          </div>

          {selected.variants.map((v, vi) => (
            <div
              key={v.key}
              className="panel"
              style={{ background: "var(--soft)", marginBottom: 8 }}
            >
              <div className="right wrap">
                <label className="kv">
                  Key:
                  <input
                    value={v.key}
                    onChange={(e) => patchVariant(vi, { key: e.target.value })}
                    style={{ width: 140 }}
                  />
                </label>
                <label className="kv">
                  Gewicht:
                  <input
                    type="number"
                    value={v.weight}
                    onChange={(e) => patchVariant(vi, { weight: Number(e.target.value) })}
                    style={{ width: 70 }}
                  />
                </label>
                <label className="kv">
                  Modell (leer = Standard):
                  <input
                    value={v.model}
                    onChange={(e) => patchVariant(vi, { model: e.target.value })}
                  />
                </label>
                <label className="kv">
                  Thinking:
                  <select
                    value={v.thinkingLevel}
                    onChange={(e) => patchVariant(vi, { thinkingLevel: e.target.value })}
                  >
                    {THINKING_LEVELS.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="kv" style={{ display: "block", marginTop: 8 }}>
                Prompt-Override (vollständiger Basis-Prompt; leer = Standard-Prompt):
                <textarea
                  style={{ width: "100%", minHeight: 140, fontFamily: "monospace" }}
                  value={v.promptOverride}
                  onChange={(e) => patchVariant(vi, { promptOverride: e.target.value })}
                  spellCheck={false}
                />
              </label>
              <p className="kv">
                Der Override ersetzt Rolle/Arbeitsweise/Regeln komplett. Die Dokumenten-Metadaten
                des Vorgangs werden weiterhin automatisch angehängt.
              </p>
              <PromptPreview override={v.promptOverride} />
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              setDrafts((prev) =>
                prev.map((d) =>
                  d.id === selected.id
                    ? {
                        ...d,
                        variants: [
                          ...d.variants,
                          {
                            key: `variante-${d.variants.length + 1}`,
                            weight: 25,
                            promptOverride: "",
                            model: "",
                            thinkingLevel: "medium",
                          },
                        ],
                      }
                    : d,
                ),
              )
            }
          >
            Variante hinzufügen
          </button>
          <div className="right" style={{ marginTop: 10 }}>
            <button type="button" className="primary" onClick={save}>
              Experiment speichern
            </button>
            <span className="kv">{status}</span>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmDeleteExp !== null}
        title="Experiment löschen"
        message="Experiment wirklich löschen? Lauf-Zuordnungen und Auswertung bleiben erhalten."
        confirmLabel="Löschen"
        danger
        onConfirm={() => {
          if (confirmDeleteExp)
            api
              .setExperiments(experiments.filter((e) => e.id !== confirmDeleteExp))
              .then(refresh)
              .catch((err: Error) => showToast(err.message));
          setConfirmDeleteExp(null);
        }}
        onCancel={() => setConfirmDeleteExp(null)}
      />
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
          {audit.map((entry) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: Audit-Einträge haben keine Primärschlüssel-Spalte in der Abfrage
            <tr key={`${entry.created_at}-${entry.action}-${entry.actor_id}`}>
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
