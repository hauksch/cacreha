import { randomUUID } from "node:crypto";
import type { AuthService } from "../auth.ts";
import type { Db } from "../db.ts";
import type { ItemService } from "../item-service.ts";
import { demoSources } from "./fixtures.ts";
import { buildDemoScripts } from "./scripts.ts";

export interface DemoAccounts {
  admin: string;
  lea: string;
  anna: string;
  ben: string;
}

export const DEMO_ACCOUNTS: Array<{
  name: string;
  role: "admin" | "teamleader" | "clerk";
  password: string;
}> = [
  { name: "admin", role: "admin", password: "admin" },
  { name: "lea", role: "teamleader", password: "lea" },
  { name: "anna", role: "clerk", password: "anna" },
  { name: "ben", role: "clerk", password: "ben" },
];

function nowMinus(hours: number): string {
  return new Date(Date.now() - hours * 3600 * 1000).toISOString();
}

function uuid(): string {
  return randomUUID().replaceAll("-", "");
}

/** Seeds users, client, the six live-run scenarios, finished items and A/B history. */
export async function seedDemo(
  db: Db,
  auth: AuthService,
  items: ItemService,
): Promise<{ itemIds: Record<string, string> }> {
  for (const account of DEMO_ACCOUNTS) {
    auth.createUser(account.name, account.role, account.password);
  }
  auth.createUser("mailer", "system");
  const anna = auth.listUsers().find((u) => u.name === "anna")!;
  const lea = auth.listUsers().find((u) => u.name === "lea")!;

  db.sqlite
    .prepare("INSERT INTO clients (id, clientno, name, settings) VALUES (?, ?, ?, '{}')")
    .run(`client_${uuid()}`, "4711", "Muster Inkasso GmbH (Demo)");

  const sources = await demoSources();
  const scripts = buildDemoScripts();
  const itemIds: Record<string, string> = {};

  // Six live-run scenarios, assigned to anna, each carrying its demo_script key.
  for (const [key, set] of Object.entries(sources)) {
    const item = await items.createItem({
      title: set.title,
      sources: set.sources,
      createdBy: anna.id,
      source: "upload",
      autoAssignUserId: anna.id,
    });
    const ingest = items.ingestData(item.id)!;
    db.sqlite
      .prepare("UPDATE work_items SET metadata = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify({ ...ingest, demo_script: key }), nowMinus(3), item.id);
    itemIds[key] = item.id;
  }

  // Finished items so worklist, sign-off and export have content.
  const finishedSpecs: Array<{ suffix: string; title: string; status: string; ageHours: number }> =
    [
      {
        suffix: "fertig-1",
        title: "Mahnung Schadensersatz — Mandant 4711",
        status: "awaiting_signoff",
        ageHours: 30,
      },
      {
        suffix: "fertig-2",
        title: "Kaufvertrag Ratenzahlung — Mandant 4711",
        status: "ready_for_export",
        ageHours: 52,
      },
      {
        suffix: "fertig-3",
        title: "Kühlhandel GmbH & Co. KG — Mandant 4711",
        status: "exported",
        ageHours: 96,
      },
    ];

  for (const spec of finishedSpecs) {
    const eml = Buffer.from(
      [
        "From: buchhaltung@musterkunde.example",
        "Subject: Vorgang für Mandant 4711",
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Demo-Vorgang: Debtor Demo Debtor, H05 500,00 EUR.",
      ].join("\r\n"),
      "utf8",
    );
    const item = await items.createItem({
      title: spec.title,
      sources: [{ filename: `demo_${spec.suffix}.eml`, data: eml }],
      createdBy: lea.id,
      source: "upload",
      autoAssignUserId: null,
    });
    const iff = {
      iff_version: "1.0",
      work_item_id: item.id,
      cases: [
        {
          clientno: "4711",
          existing_case_number: null,
          debtors: [
            {
              name: { first_name: "Demo", name1: "Debtor", name2: "", name3: "" },
              persontype: 1,
              legalform: "",
              address: { street: "Demoweg 9", zip: "12345", city: "Musterstadt", country: "DE" },
            },
          ],
          events: [
            { code: "H05", amount: 500, date: "2026-03-01", voucher_no: `RE-${spec.suffix}` },
          ],
        },
      ],
    };
    const emptyRuleResult = { ok: true, violations: [], warnings: [] };
    db.sqlite
      .prepare(
        `INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at, signed_off_at, signed_off_by)
         VALUES (?, ?, NULL, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        `sub_${uuid()}`,
        item.id,
        JSON.stringify(iff),
        JSON.stringify(emptyRuleResult),
        spec.status === "awaiting_signoff" ? "accepted" : "signed_off",
        nowMinus(spec.ageHours + 1),
        spec.status === "awaiting_signoff" ? null : nowMinus(spec.ageHours),
        spec.status === "awaiting_signoff" ? null : lea.id,
      );
    items.addMessage(item.id, null, "assistant", "Demo-Vorgang: IFF erstellt und geprüft.", "text");
    db.sqlite
      .prepare(
        "UPDATE work_items SET status = ?, completed_at = ?, updated_at = ?, created_at = ? WHERE id = ?",
      )
      .run(
        spec.status,
        nowMinus(spec.ageHours),
        nowMinus(spec.ageHours),
        nowMinus(spec.ageHours + 2),
        item.id,
      );
  }

  seedRunHistory(db, lea.id);
  return { itemIds };
}

/**
 * PII-free run history for the monitoring dashboards: a completed A/B
 * experiment („exp-prompt-v2“) where the `tight-budget` variant performs
 * better — fewer rejected submissions, lower cost.
 */
function seedRunHistory(db: Db, userId: string): void {
  // Placeholder item the history rows hang off (FK target), sorted last.
  db.sqlite
    .prepare(
      `INSERT INTO work_items (id, title, status, source, created_at, updated_at, metadata, attachment_types)
       VALUES ('demo-history', 'Verlauf (anonymisiert)', 'exported', 'api', ?, ?, '{}', '[]')`,
    )
    .run(nowMinus(400), nowMinus(400));

  const experiment = {
    id: "exp-prompt-v2",
    name: "Prompt v2 — kompaktere Regelanleitung",
    status: "done" as const,
    trafficSplit: 1,
    variants: [
      { key: "control", weight: 50 },
      { key: "tight-budget", weight: 50 },
    ],
  };
  db.sqlite
    .prepare("INSERT INTO experiments (id, definition_json, created_at) VALUES (?, ?, ?)")
    .run(experiment.id, JSON.stringify(experiment), nowMinus(240));

  // Deterministic pseudo-random pattern: offsets, usage and outcomes per run.
  const runs: Array<{
    hoursAgo: number;
    variant: string;
    input: number;
    output: number;
    turns: number;
    outcome: string;
    rejections: number;
  }> = [];
  const rng = mulberry32(4711);
  for (let i = 0; i < 30; i++) {
    const variant = i % 2 === 0 ? "control" : "tight-budget";
    const rejections = variant === "control" ? Math.floor(rng() * 3) : rng() < 0.4 ? 1 : 0;
    runs.push({
      hoursAgo: 240 - i * 8 - Math.floor(rng() * 4),
      variant,
      input: 18_000 + Math.floor(rng() * 9_000) - (variant === "tight-budget" ? 4_000 : 0),
      output: 1_400 + Math.floor(rng() * 900) - (variant === "tight-budget" ? 300 : 0),
      turns: 5 + Math.floor(rng() * 5),
      outcome: rejections === 0 && rng() < 0.85 ? "accepted" : "awaiting_user",
      rejections,
    });
  }

  for (const run of runs) {
    const runId = `run_${uuid()}`;
    const cost = ((run.input * 3 + run.output * 15) / 1_000_000) * 1;
    db.sqlite
      .prepare(
        `INSERT INTO agent_runs (id, work_item_id, user_id, model, thinking_level, experiment_id, variant_key, status, started_at, finished_at, usage_json, turns, ended_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        "demo-history",
        userId,
        "demo-agent",
        "medium",
        "exp-prompt-v2",
        run.variant,
        run.outcome,
        nowMinus(run.hoursAgo),
        nowMinus(run.hoursAgo - 1),
        JSON.stringify({
          requests: run.turns,
          input: run.input,
          output: run.output,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: run.input + run.output,
          costTotal: Number(cost.toFixed(4)),
        }),
        run.turns,
        null,
      );
    const tools = ["list_documents", "search_text", "read_document", "submit_iff"];
    tools.forEach((tool, seq) => {
      db.sqlite
        .prepare(
          "INSERT INTO tool_calls (run_id, seq, tool, args_digest, args_length, duration_ms, is_error, tool_call_id, args_summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          runId,
          seq,
          tool,
          uuid().slice(0, 16),
          40,
          120 + seq * 80,
          0,
          `seed_${runId}_${seq}`,
          tool === "list_documents" ? "alle Dokumente" : null,
          nowMinus(run.hoursAgo - 1),
        );
    });
    // Rejected submissions feed the violations histogram (control only).
    for (let r = 0; r < run.rejections; r++) {
      const ruleId = r === 0 ? "R-BALANCE-EXCEEDED" : "R-PERSONTYPE-ZERO";
      db.sqlite
        .prepare(
          `INSERT INTO iff_submissions (id, work_item_id, run_id, iff_json, rule_json, accepted, status, created_at)
           VALUES (?, 'demo-history', ?, '{}', ?, 0, 'rejected', ?)`,
        )
        .run(
          `sub_${uuid()}`,
          runId,
          JSON.stringify({ violations: [{ rule_id: ruleId }], warnings: [] }),
          nowMinus(run.hoursAgo),
        );
    }
  }
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
