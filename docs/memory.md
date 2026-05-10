# Memory

Short-term memory lives in the active message window. Session memory is stored in `messages`, `command_runs`, and `approval_requests`. Long-term project memory is stored in `memory_items` and should be embedded with pgvector once an embedding provider is configured.

After every meaningful task, save:

- summary of work
- commands and results
- approvals
- changed files
- verification evidence
- lessons learned
- runbook updates

## Implemented Session Memory

The API now maintains a session snapshot:

- `sessions.summary`: rolling compact session summary
- `sessions.task_state`: latest intent/tool status/current task state
- `messages`: full chat/tool history
- `command_runs`: recent command memory
- `memory_items`: reusable session/project memories

Endpoints:

```bash
GET /api/sessions?userId=<uuid>
GET /api/sessions/:id
GET /api/sessions/:id/messages
GET /api/sessions/:id/snapshot
GET /api/sessions/:id/memory
```

Agent prompt context now includes:

- session summary
- task state
- recent commands
- relevant session/project memories

There is an in-memory fallback for local development if PostgreSQL is unavailable, but PostgreSQL remains the source of truth for production.
