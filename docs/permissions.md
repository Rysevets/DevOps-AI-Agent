# Permissions

Risk classes:

- `READ_ONLY`: execute immediately and log.
- `WRITE`, `CREATE`, `EDIT`, `DELETE`, `DEPLOY`, `INSTALL`: create approval request with command preview.
- `DESTRUCTIVE`: require typed strong confirmation.
- `SECRET_ACCESS`: mask output and require strong approval.
- `NETWORK_SCAN`: allow only inside configured allowlist.
- `DANGEROUS`: block by default.

All tool calls create audit events. Raw secrets must not be stored in normal memory.
