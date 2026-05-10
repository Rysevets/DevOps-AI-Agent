# Local Runner

The local runner is the controlled bridge between the web/API agent and the operator machine.

It is intentionally capability-based:

- no full-home access by default
- no root-by-default execution
- no raw secret output
- all workspaces are allowlisted
- all SSH hosts are allowlisted
- write/deploy/install/delete still pass through approval policy

Modes:

- `observe`: read-only diagnostics and generation
- `assist`: writes require approval
- `operator`: destructive actions require typed confirmation
- `autonomous`: reserved for pre-approved runbooks and time-bounded scopes

Environment:

```env
LOCAL_RUNNER_ENABLED=true
LOCAL_RUNNER_MODE=assist
LOCAL_RUNNER_RUN_AS_USER=devops-agent
AGENT_ALLOWED_WORKSPACES=/home/andrej/DevOps-AI-Agent,/home/andrej/projects
AGENT_ENABLED_CAPABILITIES=shell,filesystem,git,docker,logs,security_audit,cicd_generator
AGENT_SSH_ALLOWED_HOSTS=my-server,192.168.1.10
```
