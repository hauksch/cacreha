import { useCallback, useEffect, useState } from "react";
import { api, type ExperimentDefinition } from "../api.ts";

interface ExperimentDefWithMeta extends ExperimentDefinition {}

function downloadCsv(filename: string, rows: string[][]): void {
  const csv = rows
    .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(";"))
    .join("\n");
  const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ReportingPage() {
  const [overview, setOverview] = useState<Awaited<
    ReturnType<typeof api.reportingOverview>
  > | null>(null);
  const [days, setDays] = useState(14);
  const [experiments, setExperiments] = useState<ExperimentDefWithMeta[]>([]);
  const [selectedExperiment, setSelectedExperiment] = useState<string>("");
  const [report, setReport] = useState<Awaited<ReturnType<typeof api.experimentReport>> | null>(
    null,
  );

  const loadOverview = useCallback(() => {
    api
      .reportingOverview(days)
      .then(setOverview)
      .catch(() => {});
  }, [days]);

  const loadReport = useCallback(() => {
    if (!selectedExperiment) {
      setReport(null);
      return;
    }
    api
      .experimentReport(selectedExperiment)
      .then(setReport)
      .catch(() => setReport(null));
  }, [selectedExperiment]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: one-shot mount load; selectedExperiment is only defaulted when unset
  useEffect(() => {
    api
      .experiments()
      .then((defs) => {
        const list = defs as ExperimentDefWithMeta[];
        setExperiments(list);
        if (list.length > 0 && !selectedExperiment) setSelectedExperiment(list[0]!.id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    loadReport();
  }, [loadReport]);

  return (
    <div className="page">
      <div className="panel">
        <div className="right wrap">
          <h4 style={{ margin: 0 }}>Auswertung</h4>
          <span className="spacer" style={{ flex: 1 }} />
          <label className="kv">
            Zeitraum:
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              <option value={7}>7 Tage</option>
              <option value={14}>14 Tage</option>
              <option value={30}>30 Tage</option>
              <option value={90}>90 Tage</option>
            </select>
          </label>
        </div>
        {overview && (
          <div className="metric-row">
            <MetricCard label="Runs" value={overview.totals.runs} />
            <MetricCard label="Input-Tokens" value={overview.totals.input} />
            <MetricCard label="Output-Tokens" value={overview.totals.output} />
            <MetricCard label="Kosten (geschätzt)" value={`${overview.totals.cost.toFixed(2)} €`} />
            <MetricCard
              label="Akzeptanzrate"
              value={`${(overview.totals.acceptedRate * 100).toFixed(0)} %`}
            />
          </div>
        )}
        {overview && overview.daily.length > 0 && (
          <div style={{ marginTop: 12 }}>
            <strong>Runs pro Tag</strong>
            <BarChart
              data={overview.daily.map((d) => ({
                label: d.date.slice(5),
                value: d.runs,
                detail: `${d.runs} Runs, ${d.input} in / ${d.output} out, ${d.cost.toFixed(2)} €`,
              }))}
            />
          </div>
        )}
        {overview && overview.byModel.length > 0 && (
          <table className="list" style={{ marginTop: 12 }}>
            <thead>
              <tr>
                <th>Modell</th>
                <th>Runs</th>
                <th>Input</th>
                <th>Output</th>
                <th>Kosten</th>
                <th>Akzeptanzrate</th>
              </tr>
            </thead>
            <tbody>
              {overview.byModel.map((m) => (
                <tr key={m.model}>
                  <td>{m.model}</td>
                  <td>{m.runs}</td>
                  <td>{m.input}</td>
                  <td>{m.output}</td>
                  <td>{m.cost.toFixed(2)} €</td>
                  <td>{(m.acceptedRate * 100).toFixed(0)} %</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel">
        <div className="right wrap">
          <h4 style={{ margin: 0 }}>A/B-Experimente</h4>
          <span className="spacer" style={{ flex: 1 }} />
          <select
            value={selectedExperiment}
            onChange={(e) => setSelectedExperiment(e.target.value)}
          >
            <option value="">— Experiment wählen —</option>
            {experiments.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name || e.id} ({e.status})
              </option>
            ))}
          </select>
          {report && (
            <button type="button" onClick={() => exportExperimentCsv(report)}>
              CSV exportieren
            </button>
          )}
        </div>

        {report && (
          <div>
            {report.comparison && (
              <div className={`verdict ${report.comparison.significant ? "verdict-win" : ""}`}>
                <strong>{report.comparison.note}</strong>
                {report.comparison.significant && (
                  <span className="kv">
                    {" "}
                    Δ = {(report.comparison.delta * 100).toFixed(1)} Prozentpunkte, p ≈{" "}
                    {report.comparison.pValue.toFixed(4)}, z = {report.comparison.z.toFixed(2)}.
                  </span>
                )}
              </div>
            )}
            <table className="list">
              <thead>
                <tr>
                  <th>Variante</th>
                  <th>Runs</th>
                  <th>Akzeptanzrate</th>
                  <th>Ø Turns</th>
                  <th>Ø Tokens (in/out)</th>
                  <th>Ø Kosten</th>
                  <th>Ø Ablehnungen</th>
                  <th>Rückfragen</th>
                  <th>Freigabe-/Exportpfad</th>
                </tr>
              </thead>
              <tbody>
                {report.variants.map((v) => (
                  <tr key={v.key}>
                    <td>
                      <strong>{v.key}</strong>
                      {v.key === report.controlKey && <span className="kv"> (Kontrolle)</span>}
                    </td>
                    <td>{v.runs}</td>
                    <td>{(v.acceptanceRate * 100).toFixed(0)} %</td>
                    <td>{v.avgTurns.toFixed(1)}</td>
                    <td>
                      {v.avgInputTokens.toFixed(0)} / {v.avgOutputTokens.toFixed(0)}
                    </td>
                    <td>{v.avgCost.toFixed(4)} €</td>
                    <td>
                      {v.avgRejections.toFixed(2)}{" "}
                      <span className="kv">({v.runsWithRejection} Runs)</span>
                    </td>
                    <td>
                      {v.askUserRuns} Runs / {v.totalQuestions} Fragen
                    </td>
                    <td className="kv">
                      {v.itemAwaitingSignoff}→{v.itemReadyForExport}→{v.itemExported}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="cols" style={{ marginTop: 12 }}>
              <div>
                <h4>Regelverstöße je Variante</h4>
                {report.variants.map((v) => {
                  const entries = Object.entries(v.violations);
                  return (
                    <div key={v.key} style={{ marginBottom: 8 }}>
                      <strong>{v.key}</strong>
                      {entries.length === 0 ? (
                        <p className="muted">keine</p>
                      ) : (
                        entries.map(([rule, count]) => (
                          <div key={rule} className="kv">
                            {rule}: {count}
                          </div>
                        ))
                      )}
                    </div>
                  );
                })}
              </div>
              <div>
                <h4>Werkzeugnutzung je Variante (Top 5)</h4>
                {report.variants.map((v) => (
                  <div key={v.key} style={{ marginBottom: 8 }}>
                    <strong>{v.key}</strong>
                    {v.tools.length === 0 ? (
                      <p className="muted">keine Daten</p>
                    ) : (
                      <div className="kv">
                        {v.tools
                          .slice(0, 5)
                          .map(
                            (t) =>
                              `${t.tool}: ${t.calls}× (${t.avgMs.toFixed(0)} ms, ${t.errors} Fehler)`,
                          )
                          .join(" · ")}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        {!report && <p className="muted">Kein Experiment ausgewählt.</p>}
      </div>
    </div>
  );
}

function exportExperimentCsv(
  report: NonNullable<Awaited<ReturnType<typeof api.experimentReport>>>,
): void {
  const header = [
    "Variante",
    "Runs",
    "Akzeptiert",
    "Akzeptanzrate",
    "Ø Turns",
    "Ø Input-Tokens",
    "Ø Output-Tokens",
    "Ø Kosten",
    "Ø Ablehnungen",
    "Rückfrage-Runs",
    "Fragen",
  ];
  const rows = report.variants.map((v) => [
    v.key,
    String(v.runs),
    String(v.accepted),
    v.acceptanceRate.toFixed(4),
    v.avgTurns.toFixed(2),
    v.avgInputTokens.toFixed(0),
    v.avgOutputTokens.toFixed(0),
    v.avgCost.toFixed(4),
    v.avgRejections.toFixed(2),
    String(v.askUserRuns),
    String(v.totalQuestions),
  ]);
  downloadCsv(`report-${report.experimentId}.csv`, [header, ...rows]);
}

function MetricCard({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="metric-card">
      <div className="kv">{label}</div>
      <div className="metric-value">{value}</div>
    </div>
  );
}

function BarChart({ data }: { data: Array<{ label: string; value: number; detail: string }> }) {
  const max = Math.max(1, ...data.map((d) => d.value));
  return (
    <div>
      {data.map((d) => (
        <div key={d.label} className="bar-row" title={d.detail}>
          <span className="kv bar-label">{d.label}</span>
          <div className="bar-track">
            <div className="bar-fill" style={{ width: `${(d.value / max) * 100}%` }} />
          </div>
          <span className="kv">{d.value}</span>
        </div>
      ))}
    </div>
  );
}
