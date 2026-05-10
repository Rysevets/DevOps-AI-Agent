# Security

The agent is defensive-only and must be used only on infrastructure the operator has legal rights to manage.

Minimum controls:

- mask secrets in logs and responses
- keep raw private keys out of database memory
- require approval for writes and deploys
- require typed confirmation for destructive commands
- block dangerous offensive tooling by default
- allow network scans only inside authorized allowlist
- keep immutable audit logs
- require explicit approval for Git push and production deploys
