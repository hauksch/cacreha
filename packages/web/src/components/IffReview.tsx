import { useState } from "react";
import type { IffCase } from "../api.ts";

const PERSONTYPES: Record<number, string> = {
  0: "unbekannt",
  1: "Mann",
  2: "Frau",
  3: "Einzelunternehmer",
  4: "GmbH & Co. KG",
  5: "sonstige Rechtsform",
};

const INTEREST_LABELS: Record<string, string> = {
  client_setting: "Konditionen des Mandanten",
  fixed: "fester Zinssatz",
  variable: "variabel (Basiszins + Faktor)",
};

/** Human-readable review card for an accepted IFF, shown before sign-off. */
export function IffReview({ iffJson }: { iffJson: string }) {
  const [collapsed, setCollapsed] = useState(false);
  let iff: { cases: IffCase[] };
  try {
    iff = JSON.parse(iffJson) as { cases: IffCase[] };
  } catch {
    return <div className="findings error">IFF nicht lesbar.</div>;
  }

  return (
    <div>
      <h4>
        Fallübersicht ({iff.cases.length} Fall/Fälle){" "}
        <button onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? "anzeigen" : "einklappen"}
        </button>
      </h4>
      {!collapsed &&
        iff.cases.map((c, i) => (
          <div key={i} className="panel" style={{ marginBottom: 8 }}>
            <div>
              <strong>
                Fall {i + 1} — Mandant {c.clientno}
              </strong>{" "}
              {c.existing_case_number && (
                <span className="badge">bestehender Fall {c.existing_case_number}</span>
              )}
            </div>
            {c.debtor && <DebtorCard debtor={c.debtor} label="Debtor" />}
            {c.subdebtors.map((sub, si) => (
              <DebtorCard key={si} debtor={sub} label={`Subdebitor ${si + 1}`} />
            ))}
            <table className="list">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Datum</th>
                  <th>Belegnr.</th>
                  <th>Betrag (EUR)</th>
                  <th>Zinsen</th>
                </tr>
              </thead>
              <tbody>
                {c.events.map((ev, ei) => (
                  <tr key={ei}>
                    <td>{ev.code}</td>
                    <td>{ev.date}</td>
                    <td>{ev.voucher_no ?? "—"}</td>
                    <td style={{ color: ev.amount < 0 ? "var(--danger)" : undefined }}>
                      {ev.amount.toFixed(2)}
                    </td>
                    <td>
                      {ev.interest
                        ? (INTEREST_LABELS[ev.interest.definition] ?? ev.interest.definition)
                        : "Mandant (Standard)"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </div>
  );
}

function DebtorCard({ debtor, label }: { debtor: IffCase["debtor"]; label: string }) {
  if (!debtor) return null;
  const n = debtor.name;
  const fullName = [n.first_name, n.name1, n.name2, n.name3].filter(Boolean).join(" · ");
  const a = debtor.address;
  return (
    <div style={{ margin: "8px 0" }}>
      <strong>{label}:</strong> {fullName} —{" "}
      <span className="badge">{PERSONTYPES[debtor.persontype] ?? debtor.persontype}</span>
      {debtor.legalform && <span className="kv"> ({debtor.legalform})</span>}
      <div className="kv">
        {a.street}, {a.zip} {a.city}, {a.country}
      </div>
    </div>
  );
}
