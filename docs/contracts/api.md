# HTTP API

Base URL: `/api/v1`. Two authentication realms:

- **Browser sessions** — cookie `cch_session` (HttpOnly, SameSite=Strict,
  HMAC-signed). CSRF protected by the `X-CCH-Request` custom header on
  state-changing requests. Roles: `admin`, `teamleader`, `clerk`.
- **API key** — header `Authorization: Bearer <key>` for the mail fetcher and
  other machine callers (role `system`). Only the intake endpoint accepts it.

## Intake (system role)

| Method | Path     | Purpose                                                                                                                                                                                                                                             |
| ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/items` | Create a work item. Multipart: `file` (repeatable) + `metadata` JSON (subject, source, note). Optional `Idempotency-Key` header — replaying returns the existing item. Items start unassigned, status `new`; deterministic ingest runs immediately. |

## Work items

| Method | Path                               | Roles                              | Purpose                                                                                                                                                                                       |
| ------ | ---------------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/items?status=&assignee=&client=` | clerk+                             | List with filters; clerks see all but act only on their own.                                                                                                                                  |
| GET    | `/items/:id`                       | clerk+                             | Detail incl. files, ingest metadata, submissions.                                                                                                                                             |
| POST   | `/items/:id/messages`              | assigned clerk/teamleader          | User chat message (reply to `ask_user`, context, or instruction).                                                                                                                             |
| POST   | `/items/:id/runs`                  | assigned clerk/teamleader          | Start an agent run (async; stream via WS).                                                                                                                                                    |
| POST   | `/items/:id/signoff`               | assigned clerk/teamleader          | Sign off the accepted IFF ⇒ `ready_for_export`.                                                                                                                                               |
| POST   | `/items/:id/assign`                | teamleader                         | `{user_id}` or `{user_id: null}` (unassign).                                                                                                                                                  |
| DELETE | `/items/:id`                       | teamleader (clerk: own unassigned) | Delete; only unassigned items; requires `confirm: true` body. Audited.                                                                                                                        |
| POST   | `/items/:id/files`                 | assigned clerk/teamleader          | Append documents (multipart `file`, repeatable). Refuses during an active run and on exported items; ingest re-numbers roots (`doc-0001…` after `doc-0000`) and regenerates the metadata set. |

Upload by a clerk uses the same intake endpoint (session auth) and
auto-assigns the creator; the creator may unassign themselves afterwards.

**Item visibility rule**: chat messages, tool calls, submissions and runs of an
item follow the item's visibility — a clerk can only read them for their own or
unassigned items (`requireCanSee`); teamleaders/admins see everything. The
batch export is restricted to teamleaders and above.
**Manual creation:** the intake endpoint also accepts `{title}` with no
files — an empty work item (`status: new`) that the clerk fills by
appending documents afterwards.

## Runs, submissions, export

| Method | Path                     | Purpose                                                                                                   |
| ------ | ------------------------ | --------------------------------------------------------------------------------------------------------- |
| GET    | `/runs/:id`              | clerk+; visibility follows the item. Run status, usage (tokens/cost), tool-call stats.                    |
| POST   | `/runs/:id/stop`         | Abort a running agent run.                                                                                |
| GET    | `/items/:id/submissions` | clerk+ with item visibility. IFF submission history incl. rule findings.                                  |
| POST   | `/export`                | **teamleader+**. `{item_ids}` or `{all_ready: true}` → ZIP (folders per item + `manifest.json`). Audited. |

## Admin

Users CRUD (`/users`), clients + settings (`/clients`), event-code tables
(`/config/event-codes`), retention settings (`/config/retention`),
experiments (`/experiments`, see ab-testing.md), monitoring aggregates
(`/monitoring/usage`, `/monitoring/tools`, `/monitoring/violations`,
`/monitoring/experiments/:id`), audit log (`/audit`). Admin role required.

## WebSocket

`GET /ws?item=<id>` — authenticated upgrade; pushes per-item events:
run status transitions, assistant message deltas, tool-call progress,
`ask_user` prompts, rule findings, submission accepted/rejected. Envelope:
`{type, item_id, run_id?, seq, payload, ts}`.

## Status model (work item)

`new → preparsed → queued → running ⇄ awaiting_user → awaiting_signoff →
ready_for_export → exported`, exits `failed`, `cancelled`. Transitions are
performed by the server (ingest/queue/sweeper) and authenticated endpoints
only — never by client-supplied status fields.
