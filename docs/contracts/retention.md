# Deletion concept (GDPR / retention)

The harness processes heavy PII (debtor names, addresses, financial data,
correspondence). House rule, zero tolerance: **no person data in logs,
metadata, or aggregates — and the purge must actually purge.**

Two principles drive this document:

1. **Personal data by proxy.** Everything the system _derived from_ personal
   data is itself personal data: agent chat answers that quote a document,
   IFF snapshots (debtor names/addresses), rule-finding messages (amounts,
   dates), OCR results (recognized page text), tool-call summaries (a search
   query may be a person's name), item titles (manual/API titles can name a
   person), audit details (a rename copies its new title). Each of them is
   subject to the same deletion rules as the source documents.
2. **Deletion is a mechanism, not a policy.** One purge primitive serves both
   triggers: the routine retention sweep and an individual erasure case.

The deployment is on-premise and single-node; the law-firm operating the
instance is the controller. CCH is a preprocessing pipeline — the
Fachanwendung remains the system of record for exported cases and carries the
business/legal retention periods there.

## What lives where (data map)

| Data                                                   | Storage                               | Personal data                                                   |
| ------------------------------------------------------ | ------------------------------------- | --------------------------------------------------------------- |
| Source files (eml/msg/pdf/xlsx/…)                      | file store under the data dir         | yes (direct)                                                    |
| Ingest bundle in `work_items.metadata`                 | DB JSON (full extracted doc texts)    | yes (direct, verbatim copies)                                   |
| Chat messages (user **and** assistant answers)         | DB                                    | yes (assistant = by proxy)                                      |
| IFF submissions `iff_json` (debtors, cases, amounts)   | DB                                    | yes (by proxy)                                                  |
| Rule findings `rule_json` (messages with amounts etc.) | DB                                    | yes (by proxy)                                                  |
| OCR cache `ocr_results` (recognized page text)         | DB, keyed by content hash             | yes (by proxy, item-independent!)                               |
| Tool-call `args_summary` (query/section/page snippets) | DB                                    | can be (by proxy) — digest is safe                              |
| Item title (manual „Neu" / API titles are free text)   | DB                                    | can be (by proxy)                                               |
| Audit `detail` free text (e.g. rename stores title)    | DB                                    | can be (by proxy)                                               |
| `agent_runs.ended_reason` (bounded error strings)      | DB                                    | not by design (capped at 300 chars)                             |
| Agent runs (model, variant, usage/cost, outcome)       | DB                                    | no                                                              |
| Tool-call records (name, digest, length, duration)     | DB                                    | no                                                              |
| Queue jobs (payload = item/user ids)                   | DB                                    | no (pruned when older than retention)                           |
| Audit log (action, actor id, target id, timestamp)     | DB                                    | no (after detail redaction)                                     |
| Export ZIPs                                            | generated on the fly, never persisted | yes (transient, then outside system)                            |
| Plaintext trace (`/items/:id/trace`)                   | generated on demand, never persisted  | yes (admin-only, audited)                                       |
| DB backups (`npm run db:backup`)                       | snapshot files in the backup dir      | yes (full snapshot, see below)                                  |
| HTTP logs (pino)                                       | stdout/journald                       | no — ids and codes only, cookies/authorization headers redacted |
| Eval reports (`data/eval/`, gitignored)                | local files                           | no — synthetic fixtures only                                    |
| Demo instance (`data/demo/`)                           | separate data dir                     | synthetic; wiped on every boot                                  |
| Browser (SPA)                                          | `localStorage` theme key only         | no                                                              |
| Login rate limiter                                     | in-memory (5 min window)              | IP addresses only, not persisted                                |

## Deletion triggers

### 1. Routine retention sweep

An hourly sweeper (interval in `packages/server/src/index.ts`) purges items
whose retention window expired. An item is **terminal** when it reaches
`exported`, `failed`, or `cancelled`; `retention_days` (default **14**,
runtime-changeable in Verwaltung) counts from terminal state. Per item, one
pass deletes:

- stored source files (disk) and their `files` rows,
- the ingest bundle in `work_items.metadata` (all extracted document texts),
- all chat messages (user and agent side),
- `iff_json` **and** `rule_json` of every submission (blanked to `{}`),
- `args_summary` of the item's tool calls (nulled; digest/length/duration
  stay),
- free-text `audit_log.detail` rows for the item (facts stay),
- the item title (replaced with `(bereinigt)` — titles are free text on
  manual/API items),
- OCR cache entries whose content hash no longer exists in **any** item's
  files (the cache is content-addressed and shared; entries referenced by
  other live items legitimately survive),
- stale done/failed queue jobs (housekeeping, ids only).

### 2. Individual erasure (Art. 17 GDPR)

A specific erasure request is served by **manual item deletion** — the same
path as the sweep, executed immediately: the assigned clerk (or leadership
for assigned items) deletes with confirmation. Manual deletion additionally
runs the orphan-OCR cleanup, so recognized page text of the deleted files is
gone even though the retention sweeper hasn't fired. Deletion is an audited
action (`item.delete`); the audit row intentionally does **not** copy the
title.

Erasure requests that arrive after an export are answered by pointing to the
Fachanwendung (system of record) — CCH holds only the preprocessing copy,
which dies at the next retention sweep or on manual deletion.

### What a purged item leaves behind (tombstone)

The anonymized work-item row survives with `purged_at`, terminal status,
`attachment_types` (type names only), the PII-free run/tool/monitoring
statistics and audit facts (action, actor id, target id, timestamp — details
redacted). Those are the retained „records on how items got processed and
with what result"; they never contain person data and may be kept
indefinitely. The tombstone documents that deletion happened — it is the
accounting record for the purge itself.

## Backups

`npm run db:backup` writes full SQLite snapshots (`VACUUM INTO`); pruning
keeps the newest `CCH_BACKUP_KEEP` (default 14). Snapshots therefore contain
PII that the live database has already shed. Position:

- **Routine deletion** is deferred by the bounded backup rotation: a snapshot
  containing a given item's PII is deleted as soon as it ages out of the
  keep-window. The window is deliberate, documented, and much shorter than
  any statutory retention period.
- **Erasure cases**: for a definitive erasure, delete the affected snapshots
  (or all of them — `db:backup` recreates a clean one), or run the
  restore → purge → re-backup cycle. Which route applies is an operator
  decision per request; both are compatible with the concept.
- Backup directories must be access-protected like the data directory
  (same threat model: full PII).

## Consequences for implementation

- Error messages, logs and forever-kept columns must never quote document
  content; use doc-ids, codes, sizes, hashes. `ended_reason` is capped at
  300 chars at write time for the same reason.
- New persisted columns need a row in the data map above with an explicit
  personal-data verdict; free-text fields need a purge-time redaction.
- Exported ZIPs are streamed to the browser and never written to disk; once
  downloaded they are outside the system (manifest shows item ids + titles).
- The purge is tested: the retention suite asserts zero PII — including the
  proxy fields (`rule_json`, `args_summary`, title, audit details) — and
  zero orphaned OCR entries after both triggers, while the anonymized record
  survives.
