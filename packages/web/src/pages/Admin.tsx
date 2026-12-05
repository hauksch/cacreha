import { useCallback, useEffect, useState } from "react";
import { api } from "../api.ts";
import { useAuth } from "../auth.tsx";

export function AdminPage() {
  const { user } = useAuth();
  const [usage, setUsage] = useState<{
    aggregate: Record<string, number>;
    by_variant: Record<string, Record<string, number>>;
  } | null>(null);
  const [tools, setTools] = useState<
    Array<{ tool: string; calls: number; avg_ms: number; errors: number }>
  >([]);
  const [violations, setViolations] = useState<Record<string, number>>({});
  const [audit, setAudit] = useState<
    Array<{ actor_id: string; action: string; target: string; detail: string; created_at: string }>
  >([]);
  const [experiments, setExperiments] = useState(JSON.stringify([], null, 2));
  const [status, setStatus] = useState("");

  const refresh = useCallback(() => {
    api
      .monitoringUsage()
      .then(setUsage)
      .catch(() => {});
    api
      .monitoringTools()
      .then(setTools)
      .catch(() => {});
    api
      .monitoringViolations()
      .then(setViolations)
      .catch(() => {});
    if (user?.role === "admin")
      api
        .audit()
        .then(setAudit)
        .catch(() => {});
    api
      .experiments()
      .then((defs) => setExperiments(JSON.stringify(defs, null, 2)))
      .catch(() => {});
  }, [user?.role]);

  useEffect(refresh, [refresh]);

  const saveExperiments = () => {
    try {
      const definitions = JSON.parse(experiments) as Array<Record<string, unknown>>;
      api
        .setExperiments(definitions)
        .then(() => setStatus("Gespeichert."))
        .catch((err: Error) => setStatus(err.message));
    } catch (err) {
      setStatus(`Ungültiges JSON: ${String(err)}`);
    }
  };

  const createUser = (form: FormData) => {
    api
      .createUser(
        String(form.get("name")),
        String(form.get("role")),
        String(form.get("password") ?? ""),
      )
      .then(() => setStatus("Benutzer angelegt."))
      .catch((err: Error) => setStatus(err.message));
  };

  return (
    <div className="page">
      {user?.role === "admin" && (
        <div className="panel">
          <h4>Benutzer anlegen</h4>
          <form
            className="right"
            onSubmit={(e) => {
              e.preventDefault();
              createUser(new FormData(e.target as HTMLFormElement));
            }}
          >
            <input name="name" placeholder="Name" required />
            <select name="role">
              <option value="clerk">clerk</option>
              <option value="teamleader">teamleader</option>
              <option value="admin">admin</option>
              <option value="system">system (API)</option>
            </select>
            <input name="password" placeholder="Passwort (optional bei system)" />
            <button className="primary" type="submit">
              Anlegen
            </button>
            {status && <span className="kv">{status}</span>}
          </form>
        </div>
      )}

      <div className="panel">
        <h4>Token-/Kosten-Monitoring</h4>
        {usage && (
          <table className="list">
            <thead>
              <tr>
                <th>Runs</th>
                <th>Input-Tokens</th>
                <th>Output-Tokens</th>
                <th>Kosten (geschätzt)</th>
                <th>Turns</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{usage.aggregate.runs}</td>
                <td>{usage.aggregate.input}</td>
                <td>{usage.aggregate.output}</td>
                <td>{usage.aggregate.cost?.toFixed(4) ?? "—"}</td>
                <td>{usage.aggregate.turns}</td>
              </tr>
            </tbody>
          </table>
        )}
        {Object.keys(usage?.by_variant ?? {}).length > 0 && (
          <p className="kv">
            Nach Variante:{" "}
            {Object.entries(usage!.by_variant)
              .map(([key, v]) => `${key}: ${v.runs} Runs, ${v.input} in / ${v.output} out`)
              .join(" · ")}
          </p>
        )}
      </div>

      <div className="cols">
        <div className="panel">
          <h4>Werkzeug-Statistik</h4>
          <table className="list">
            <thead>
              <tr>
                <th>Werkzeug</th>
                <th>Aufrufe</th>
                <th>Ø Dauer</th>
                <th>Fehler</th>
              </tr>
            </thead>
            <tbody>
              {tools.map((t) => (
                <tr key={t.tool}>
                  <td>{t.tool}</td>
                  <td>{t.calls}</td>
                  <td>{t.avg_ms?.toFixed(0)} ms</td>
                  <td>{t.errors}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="panel">
          <h4>Regelverstöße (nach Regel)</h4>
          {Object.keys(violations).length === 0 ? (
            <p className="muted">Keine abgelehnten Einreichungen.</p>
          ) : (
            Object.entries(violations).map(([rule, count]) => (
              <div key={rule} className="findings">
                <span className="error">
                  {rule}: {count}
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="panel">
        <h4>A/B-Experimente</h4>
        <textarea
          style={{ width: "100%", minHeight: 180 }}
          value={experiments}
          onChange={(e) => setExperiments(e.target.value)}
          spellCheck={false}
        />
        <div className="right" style={{ marginTop: 8 }}>
          <button className="primary" onClick={saveExperiments}>
            Speichern
          </button>
          <span className="kv">{status}</span>
        </div>
      </div>

      {user?.role === "admin" && (
        <div className="panel">
          <h4>Audit-Log</h4>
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
      )}
    </div>
  );
}
