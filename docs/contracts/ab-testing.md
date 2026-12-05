# A/B testing & monitoring

Built in from day one so prompt/tool/workflow changes are measured, not
guessed. All metrics are PII-free (see retention.md).

## Experiments

An experiment targets runs and compares **variants**. Variant fields:

```json
{
  "id": "exp-2026-12-pdf-scans",
  "name": "scan-pdf prompt variants",
  "match": { "attachment_types": ["pdf"] },
  "traffic_split": 1.0,
  "status": "active",
  "variants": [
    { "key": "control", "weight": 50 },
    {
      "key": "tight-budget",
      "weight": 50,
      "patch": {
        "system_prompt_patch": "…",
        "disabled_tools": [],
        "model": "…",
        "thinking_level": "low"
      }
    }
  ]
}
```

Assignment is **deterministic**: `hash(experiment_id, agent_run_id)` picks a
variant by weight, so replays and audits stay stable. The resolved variant is
recorded on `agent_runs`. Matching buckets come from ingest attachment types
(`pdf`, `eml`, `xlsx`, …) so experiments can target specific document kinds.

## What the baseline measures

Per run / per variant:

- sign-off rate (accepted IFF → signed off) and rejected-submission count
- rule violations by rule id (frequency = which rules the model struggles with)
- turns per run, `ask_user` frequency (uncertainty signal)
- token usage and estimated cost per item (pi-ai per-message usage)
- latency per run and per tool call
- tool-call histograms and **frequent tool sequences** (n-gram mining over
  the ordered tool-call names per run) — the „common workflows“ data used to
  iterate on tools and prompt guidance
- **edit distance** between the last submitted IFF and the signed-off IFF —
  the ground-truth signal: when a clerk corrects the model's output before
  sign-off, that diff per variant shows which variant is actually right more
  often.

## Dashboards (admin role)

`/monitoring/usage` (tokens/cost over time, by user/model/experiment),
`/monitoring/tools` (call frequency + top sequences),
`/monitoring/violations` (rule-id histogram), and per-experiment comparison
views combining the metrics above.
