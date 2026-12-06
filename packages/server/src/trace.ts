import type { Db } from "./db.ts";
import type { ItemService } from "./item-service.ts";

/**
 * Plaintext trace of one work item for admin review: item header, file
 * manifest, runs, the full chat, tool calls, IFF submissions with rule
 * findings and audit entries. Deliberately human-readable plain text (no
 * JSON dump except the IFFs themselves).
 */

const RULE = "═".repeat(78);
const SECTION = "─".repeat(78);

export function buildItemTrace(db: Db, items: ItemService, itemId: string): string | null {
  const item = items.getItem(itemId);
  if (!item) return null;
  const out: string[] = [];

  out.push(RULE);
  out.push(`TRACE VORGANG ${item.id}`);
  out.push(`Erstellt:  ${item.created_at}   Status: ${item.status}`);
  out.push(`Titel:     ${item.title}`);
  out.push(`Zuweisung: ${item.assigned_user_id ?? "nicht zugewiesen"}`);
  out.push(`Quelle:    ${item.source}  (${item.attachment_types.join(", ") || "keine Anhänge"})`);
  if (item.completed_at) out.push(`Abchluss:  ${item.completed_at}`);
  out.push(`Export:    ${new Date().toISOString()}`);
  out.push(RULE);

  const ingest = items.ingestData(itemId);
  out.push("", `── DATEIEN ──`);
  if (ingest) {
    for (const m of ingest.bundle.manifest) {
      out.push(
        `${m.docId}  ${m.filename}  ${m.type}  ${m.size}B  ${m.status}${m.detail ? ` (${m.detail})` : ""}`,
      );
    }
  } else {
    out.push("(keine Ingest-Daten — Quelldateien wurden bereits gelöscht)");
  }

  const runs = db.sqlite
    .prepare(
      "SELECT id, user_id, model, thinking_level, experiment_id, variant_key, status, started_at, finished_at, usage_json, turns, ended_reason FROM agent_runs WHERE work_item_id = ? ORDER BY started_at, rowid",
    )
    .all(itemId) as Array<Record<string, unknown>>;
  out.push("", `── AGENT-LÄUFE (${runs.length}) ──`);
  for (const run of runs) {
    out.push(
      `[${run.started_at}] ${run.id}`,
      `  Modell: ${run.model} (thinking ${run.thinking_level})${
        run.variant_key ? `  A/B: ${run.experiment_id}/${run.variant_key}` : ""
      }`,
      `  Status: ${run.status}  Turns: ${run.turns}  Ende: ${run.ended_reason ?? "—"}`,
      `  Nutzung: ${run.usage_json}`,
    );
  }
  if (runs.length === 0) out.push("(keine Läufe)");

  const messages = db.sqlite
    .prepare(
      "SELECT role, kind, content, created_at FROM messages WHERE work_item_id = ? ORDER BY created_at, rowid",
    )
    .all(itemId) as Array<{ role: string; kind: string; content: string; created_at: string }>;
  out.push("", `── VERLAUF / CHAT (${messages.length}) ──`);
  for (const m of messages) {
    let content = m.content;
    if (m.kind === "question") {
      try {
        const parsed = JSON.parse(content) as { question: string; options?: string[] };
        content = `${parsed.question}${parsed.options?.length ? ` [Optionen: ${parsed.options.join(" | ")}]` : ""}`;
      } catch {
        // keep raw
      }
    }
    const label =
      m.kind === "question"
        ? "RÜCKFRAGE (Agent)"
        : m.kind === "answer"
          ? "ANTWORT (Benutzer)"
          : m.role === "user"
            ? "BENUTZER"
            : "AGENT";
    for (const line of content.split("\n")) out.push(`[${m.created_at}] ${label}: ${line}`);
  }
  if (messages.length === 0) out.push("(keine Nachrichten)");

  const tools = db.sqlite
    .prepare(
      `SELECT tc.run_id, tc.tool, tc.args_summary, tc.duration_ms, tc.is_error, tc.created_at
       FROM tool_calls tc WHERE tc.run_id IN (SELECT id FROM agent_runs WHERE work_item_id = ?)
       ORDER BY tc.created_at, tc.id`,
    )
    .all(itemId) as Array<Record<string, unknown>>;
  out.push("", `── WERKZEUGAUFRUFE (${tools.length}) ──`);
  for (const t of tools) {
    out.push(
      `[${t.created_at}] ${t.tool}${t.args_summary ? ` — ${t.args_summary}` : ""}  ${
        t.is_error ? "FEHLER" : "ok"
      }${t.duration_ms !== null ? `, ${Number(t.duration_ms)} ms` : ""}  (${t.run_id})`,
    );
  }
  if (tools.length === 0) out.push("(keine Werkzeugaufrufe)");

  const submissions = db.sqlite
    .prepare(
      "SELECT id, run_id, iff_json, rule_json, accepted, status, created_at, signed_off_at, signed_off_by FROM iff_submissions WHERE work_item_id = ? ORDER BY created_at, rowid",
    )
    .all(itemId) as Array<Record<string, unknown>>;
  out.push("", `── IFF-EINREICHUNGEN (${submissions.length}) ──`);
  for (const s of submissions) {
    out.push(
      `[${s.created_at}] ${s.id}  ${s.accepted ? "angenommen" : "abgelehnt"}  Status: ${s.status}${
        s.signed_off_at ? `  Freigabe: ${s.signed_off_at} durch ${s.signed_off_by}` : ""
      }`,
    );
    try {
      const rule = JSON.parse(String(s.rule_json)) as {
        violations?: Array<{ rule_id: string; path: string; message: string }>;
        warnings?: Array<{ rule_id: string; path: string; message: string }>;
      };
      for (const v of rule.violations ?? [])
        out.push(`  VERSTOSS [${v.rule_id}] ${v.path}: ${v.message}`);
      for (const w of rule.warnings ?? [])
        out.push(`  WARNUNG  [${w.rule_id}] ${w.path}: ${w.message}`);
    } catch {
      // keep raw below
    }
    out.push("  IFF:", indent(String(s.iff_json), "    "));
  }
  if (submissions.length === 0) out.push("(keine Einreichungen)");

  const audit = db.sqlite
    .prepare(
      "SELECT actor_id, action, detail, created_at FROM audit_log WHERE target = ? OR detail LIKE ? ORDER BY id",
    )
    .all(itemId, `%${itemId}%`) as Array<Record<string, unknown>>;
  if (audit.length > 0) {
    out.push("", `── AUDIT (${audit.length}) ──`);
    for (const a of audit) {
      out.push(
        `[${a.created_at}] ${a.action} von ${a.actor_id}${a.detail ? ` — ${a.detail}` : ""}`,
      );
    }
  }

  return `${out.join("\n")}\n`;
}

function indent(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}
