# casecreationharness

AI harness for creating German debt-collection cases (Inkasso-Fälle) from mixed-format
inbound documents. Work items (chats) are explored by an LLM agent using a document tool
suite; the agent produces a versioned intermediate format (IFF, JSON) that is validated by
a rule machine and converted into the Fachanwendung import format (XML) for batch export.

German Fachbegriffe are quoted; the domain language lives in `docs/contracts/`.

## Layout

| Path               | Purpose                                                                                                        |
| ------------------ | -------------------------------------------------------------------------------------------------------------- |
| `docs/contracts/`  | Versioned contracts: IFF JSON Schema, export XML shape, API, retention, A/B testing                            |
| `packages/domain/` | IFF schema + types, event-code tables (H/K/Z), persontype classifier, name splitter, rule machine, serializers |
| `packages/ingest/` | Deterministic intake: format detection, per-format extraction, structured text, manifest tree                  |
| `packages/agent/`  | Agent runtime on pi-mono (`pi-ai`, `pi-agent-core`): prompt assembly, tool suite, run loop                     |
| `packages/server/` | Fastify app: auth/roles, REST + WebSocket, SQLite, batch queue, retention sweeper                              |
| `packages/web/`    | React + Vite frontend: chat UI, worklist, admin, dashboards                                                    |

## Status

Work in progress — see the milestone plan in the repository history.
