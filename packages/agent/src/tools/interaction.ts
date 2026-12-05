import { checkIff, parseIff, type RuleContext } from "@cch/domain";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { arr, int, nullable, num, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { RunCallbacks } from "../types.ts";

/**
 * IFF parameter schema. This mirrors the zod contract in @cch/domain in a
 * model-friendly shape (flat, with descriptions); the rule machine remains the
 * authoritative validator — the agent's JSON is parsed with the zod schema at
 * submission time, not trusted from this declaration.
 */
export function iffParameterSchema() {
  const interest = union(
    [
      obj({
        definition: str({ description: '"client_setting" = Konditionen des Mandanten (Standard)' }),
      }),
      obj({
        definition: str({ description: '"fixed"' }),
        rate_pct: num(),
        start_date: str({ description: "ISO YYYY-MM-DD" }),
        actual_amount: num(),
      }),
      obj({
        definition: str({ description: '"variable"' }),
        factor_pct: num(),
        start_date: str({ description: "ISO YYYY-MM-DD" }),
        actual_amount: num(),
      }),
    ],
    { description: "Zinsdefinition (bei Hauptforderungen; Weglassen = client_setting)" },
  );
  const event = obj({
    code: str({
      description: "5-Zeichen-Ereigniscode: H… Hauptforderung, K… Kosten, Z… Zahlung/Gutschrift",
    }),
    amount: num({ description: "Euro, max. 2 Nachkommastellen; Gutschriften NEGATIV" }),
    date: str({ description: "ISO YYYY-MM-DD" }),
    voucher_no: opt(str({ description: "Belegnummer (Hauptforderungen meist vorhanden)" })),
    interest: opt(interest),
  });
  const debtor = obj({
    name: obj({
      first_name: str(),
      name1: str(),
      name2: str(),
      name3: str(),
    }),
    persontype: int({
      description:
        "0 unbekannt, 1 Mann, 2 Frau, 3 Einzelunternehmer, 4 GmbH & Co. KG, 5 sonstige Rechtsform",
    }),
    legalform: str(),
    address: obj({ street: str(), zip: str(), city: str(), country: str() }),
  });
  return obj({
    iff_version: str({ description: 'immer "1.0"' }),
    work_item_id: opt(str({ description: "wird vom System gesetzt" })),
    cases: arr(
      obj({
        clientno: str({ description: "Mandant („Gläubiger“)" }),
        existing_case_number: nullable(str()),
        debtors: arr(debtor, {
          description:
            "Die echten Schuldner (1..n). Bei „Schuldnermeinschaft“ werden ≥ 2 angegeben — der komposite SG-Hauptdebitor wird beim Export automatisch abgeleitet und gehört NICHT hier hinein.",
        }),
        events: arr(event),
      }),
    ),
  });
}

export interface SubmissionState {
  attempts: number;
}

export function askUserTool(callbacks: RunCallbacks): AgentTool<typeof askUserParams> {
  const askUserParams = obj({
    question: str({ description: "Konkrete Frage an den Sachbearbeiter" }),
    options: opt(arr(str(), { description: "Antwortoptionen, falls sinnvoll" })),
  });
  return {
    name: "ask_user",
    label: "Benutzer fragen",
    description:
      "Stellt dem Sachbearbeiter eine Rückfrage und endet bis zur Antwort. Nutzen bei echten Unklarheiten.",
    parameters: askUserParams,
    execute: async (_id, params, signal, onUpdate) => {
      onUpdate?.({
        content: [{ type: "text", text: `Frage an Benutzer: ${params.question}` }],
        details: {},
      });
      const reply = await callbacks.askUser(params.question, params.options);
      void signal;
      return {
        content: [{ type: "text", text: `Antwort des Benutzers: ${reply}` }],
        details: { asked: params.question, reply },
      };
    },
  };
}

export function submitIffTool(
  callbacks: RunCallbacks,
  rules: RuleContext,
  state: SubmissionState,
  workItemId: string,
): AgentTool<typeof submitIffParams> {
  const submitIffParams = iffParameterSchema();
  return {
    name: "submit_iff",
    label: "IFF einreichen",
    description:
      "Reicht das Intermediate Import Format ein. Wird sofort per Regelprüfung validiert; Verstöße kommen als Feedback zurück.",
    parameters: submitIffParams,
    execute: async (_id, params) => {
      state.attempts++;
      const iffInput = { ...params, work_item_id: workItemId } as Record<string, unknown>;

      const parsed = parseIff(iffInput);
      if (!parsed.ok) {
        const lines = parsed.issues
          .map((i) => `- ${i.path || "(document)"}: ${i.message}`)
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `REJECTED (Schema). Korrigiere die folgenden Fehler und reiche erneut ein:\n${lines}`,
            },
          ],
          details: { kind: "schema_errors", issues: parsed.issues },
        };
      }

      const result = checkIff(parsed.iff, rules);
      await callbacks.onSubmission(parsed.iff, result, result.ok);

      if (!result.ok) {
        const lines = result.violations
          .map((v) => `- [${v.rule_id}] ${v.path}: ${v.message}`)
          .join("\n");
        const warnings = result.warnings
          .map((v) => `- [${v.rule_id}] ${v.path}: ${v.message}`)
          .join("\n");
        return {
          content: [
            {
              type: "text",
              text: `REJECTED (Regelprüfung). Behebe die Fehler und reiche erneut ein:\n${lines}${warnings ? `\nWarnungen (blockieren nicht, aber vermeiden):\n${warnings}` : ""}`,
            },
          ],
          details: {
            kind: "rule_errors",
            violations: result.violations,
            warnings: result.warnings,
          },
        };
      }

      const warningNote =
        result.warnings.length > 0
          ? `\nHinweise (blockieren nicht): ${result.warnings.map((w) => `[${w.rule_id}] ${w.message}`).join("; ")}`
          : "";
      return {
        content: [
          {
            type: "text",
            text: `ACCEPTED — das IFF wurde gespeichert und wartet auf die menschliche Freigabe. Fasse in 2–3 Sätzen zusammen, welche Fälle du erstellt hast, und beende dann die Ausführung.${warningNote}`,
          },
        ],
        details: { kind: "accepted", warnings: result.warnings },
      };
    },
  };
}
