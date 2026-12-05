# Retention & data privacy

The harness processes heavy PII (debtor addresses, correspondence). House
rule, zero tolerance: **no person data in logs, metadata, or aggregates — and
the purge must actually purge.**

## What lives where

| Data                                                         | Storage                             | Contains PII    |
| ------------------------------------------------------------ | ----------------------------------- | --------------- |
| Source files (eml/msg/pdf/…)                                 | file store under the data dir       | yes             |
| Ingest artifacts (structured text, OCR cache, manifests)     | file store + DB JSON                | yes             |
| Chat messages                                                | DB                                  | yes             |
| IFF submissions + signed-off snapshot                        | DB                                  | yes             |
| Export ZIPs                                                  | generated on the fly, not persisted | yes (transient) |
| Agent runs (model, variant, usage/cost, turn count, outcome) | DB                                  | no              |
| Tool-call records (name, duration, arg digest, error)        | DB                                  | no*             |
| Rule findings as counts by rule id                           | DB                                  | no              |
| Audit log (action, actor id, target id)                      | DB                                  | no              |

\* tool-call arguments are stored only as a digest (hash + length), never raw
— search queries can quote document content.

## Purge

A sweeper runs daily (configurable). An item is **terminal** when it reaches
`exported`, `failed`, or `cancelled`. `retention_days` (default **14**) after
reaching terminal state, the sweeper deletes in one pass:

- stored source files and ingest artifacts (files + extracted text/OCR cache),
- chat messages,
- IFF submissions and the signed-off snapshot.

Deleted rows leave **anonymized tombstones**: work item row retained with
`purged_at`, original status, attachment-type list (e.g. `["eml","pdf"]`),
and the PII-free run/tool statistics. Those statistics are the retained
„records on how items got processed and with what result“ — they never
contain person data, so they may be kept indefinitely.

Manual deletion by a user (unassigned items only, confirm required) runs the
same purge path immediately.

## Consequences for implementation

- Error messages and logs must never quote document content; use doc-ids,
  codes, sizes, and hashes (same discipline as the incoco spec and the
  auskunftslauf brief).
- Exported ZIPs are streamed to the browser and not written to disk; once
  downloaded they are outside the system (documented to the user).
- The purge is tested: a test asserts zero PII remains in DB and file store
  after purging, while the anonymized record survives.
