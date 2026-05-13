# devops-agent

Production-ready каркас персонального DevOps AI-агента в стиле Codex IDE.

## Важно Про Ветку Для Установки

Актуальная версия с desktop runtime и документацией находится в ветке:

```bash
devops-agent-release-docs-2026-05-13
```

Для установки по инструкции используйте:

```bash
git clone --branch devops-agent-release-docs-2026-05-13 --single-branch https://github.com/Rysevets/DevOps-AI-Agent.git
cd DevOps-AI-Agent
```

Обычный `git clone` забирает default branch `main`, который может не содержать desktop runtime из документации.

Для Linux x86_64/amd64 смотрите отдельную памятку: `INSTALL_X86_64.md`.

## Что входит

- Monorepo на npm workspaces.
- `apps/web`: Next.js Web UI с чатом, streaming, статусами агента, approvals, terminal output, diff viewer и model settings.
- `apps/api`: TypeScript Fastify API с agent core, LLM router, permission engine, tool executor, audit logging, session/project memory.
- PostgreSQL + pgvector, Redis, audit log и схема для `users`, `sessions`, `messages`, `projects`, `servers`, `command_runs`, `approval_requests`, `audit_logs`, `memory_items`.
- OpenAI-compatible provider router: `ai.cc` и локальный endpoint/Ollama.
- MCP-compatible registry/interfaces для будущих tool servers.
- Tool layer: shell, SSH wrapper, filesystem, Git, Docker, Kubernetes, Jenkins, CI/CD generator, logs, security audit, package manager и cloud placeholder.
- Computer Use plugin: controlled browser-use через локальный Chrome/Chromium, с approval для интерактивных действий.
- Desktop Use plugin: full desktop-use adapters для Linux/macOS/Windows, с approval для click/type/key.
- Local Runner policy для контролируемого доступа к рабочей среде оператора: allowlisted workspaces, capabilities, SSH hosts и режимы `observe/assist/operator/autonomous`.
- Approval policy:
  - `READ_ONLY` выполняется без подтверждения.
  - `WRITE`, `CREATE`, `EDIT`, `DELETE`, `DEPLOY`, `INSTALL` требуют approval.
- `DESTRUCTIVE` требует усиленного подтверждения. В MVP это помечается как strong approval; отдельный UX-флоу с typed confirmation оставлен как production TODO.
- `DANGEROUS` блокируется default policy.
- `SECRET_ACCESS` требует approval и маскирования.
- `NETWORK_SCAN` разрешается только в allowlist.
- Secret redaction для логов и ответов.
- Тесты command classification и redaction.

## Быстрый запуск

```bash
cp .env.example .env
npm install
docker compose up -d postgres redis
npm run db:migrate
npm run dev:api
npm run dev -w @devops-agent/worker
npm run dev:web
```

Открой:

- Web UI: http://localhost:3000
- API health: http://localhost:4000/api/health

`worker` обрабатывает долгие approved-команды через BullMQ/Redis queue `command_runner`.
Если Redis или worker недоступны, API использует in-process fallback runner, чтобы MVP не стопорился, но для production запускайте worker отдельно.

Если `AI_CC_API_KEY` не задан, API использует deterministic fallback, чтобы UI и agent loop оставались проверяемыми без внешнего LLM.

## Проверка permission engine

```bash
npm test -w @devops-agent/api
```

## Long-running commands

После approval долгие SSH/deploy операции не держат HTTP-запрос открытым:

1. API переводит `command_runs.status` в `queued`.
2. Job отправляется в BullMQ queue `command_runner`.
3. Worker переводит команду в `running`, выполняет её, сохраняет `stdout/stderr/exit_code`.
4. Итоговый tool output и summary добавляются в session memory.
5. Web UI poll-ит `/api/sessions/:id/snapshot` и подтягивает результат после refresh или прямо во время работы.

Production режим:

```bash
docker compose up -d postgres redis
npm run dev:api
npm run dev -w @devops-agent/worker
npm run dev:web
```

Для локальной отладки без Redis можно включить fallback:

```env
COMMAND_QUEUE_MODE=inline
```

Примеры классификации:

- `ls -la`, `docker ps`, `cat /var/log/syslog` → `READ_ONLY`
- `echo hi > file`, `chmod 600 file` → `WRITE`
- `touch file`, `mkdir dir` → `CREATE`
- `sed -i ...`, `git commit` → `EDIT`
- `rm file`, `kubectl delete pod app` → `DELETE`
- `docker compose up -d`, `terraform apply` → `DEPLOY`
- `apt-get install nginx`, `npm install` → `INSTALL`
- `rm -rf /`, `mkfs.ext4 /dev/sda`, `reboot` → `DESTRUCTIVE`
- `cat .env`, `printenv` → `SECRET_ACCESS`
- `nmap 192.168.1.10` → `NETWORK_SCAN`
- `sqlmap`, `hydra`, `curl ... | sh` → `DANGEROUS`

## Agent loop

`AgentCore` реализует MVP-цикл:

1. `observe`: сохраняет пользовательский запрос и пишет audit event.
2. `think`: вызывает LLM router.
3. `plan`: ищет явный tool intent в fenced/inline command.
4. `request/execute tool`: запускает tool executor или создает approval request.
5. `verify`: пишет audit event и возвращает tool output.
6. `summarize`: сохраняет assistant message.
7. `save memory`: пишет summary в `memory_items`.

## Безопасность и ограничения MVP

Агент предназначен только для инфраструктуры, на которую у оператора есть законные права доступа. MVP уже не выполняет state-changing команды без approval, но production-развитие должно добавить:

- RBAC и реальную аутентификацию пользователей.
- Strong approval UX для `DESTRUCTIVE`: typed phrase, second operator или hardware/security-key step.
- Host allowlists для SSH и deploy targets.
- Secret manager integration вместо env/plain text.
- Sandboxed command runners и per-project workspace isolation.
- Полную MCP server transport-реализацию.
- Embeddings provider для `memory_items.embedding`.
- Replayable run traces и artifact storage для diff/patch/deploy evidence.

## Local Runner Policy

Агент не получает полный доступ к компьютеру. Он работает через контролируемый local runner:

```env
LOCAL_RUNNER_ENABLED=true
LOCAL_RUNNER_MODE=assist
AGENT_ALLOWED_WORKSPACES=/home/andrej/DevOps-AI-Agent,/home/andrej/projects
AGENT_ENABLED_CAPABILITIES=shell,filesystem,git,docker,logs,security_audit,cicd_generator,computer_use,desktop_use
AGENT_SSH_ALLOWED_HOSTS=my-server,192.168.1.10
COMPUTER_USE_BROWSER_PATH=/usr/bin/google-chrome
COMPUTER_USE_HEADLESS=true
```

Проверить текущие права:

```bash
curl http://localhost:4000/api/runtime/policy
curl http://localhost:4000/api/runtime/capabilities
```

Всё вне `AGENT_ALLOWED_WORKSPACES` блокируется до запуска команды. SSH разрешён только для `AGENT_SSH_ALLOWED_HOSTS`.

## Структура

```text
apps/
  api/      Fastify API, agent core, tools, permissions, LLM router
  web/      Next.js UI
packages/
  shared/   Shared TypeScript contracts
  database/ SQL migrations
docker/     Dockerfiles
```
