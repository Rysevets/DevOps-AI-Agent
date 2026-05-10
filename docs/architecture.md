# Architecture

`devops-agent` is a monorepo with a Next.js Web UI, Fastify TypeScript API, PostgreSQL/pgvector memory, Redis transient state, worker queues, and an MCP-compatible tools layer.

The model is the reasoning engine; all infrastructure actions happen through controlled tools. The runtime loop is:

1. observe user input and current context
2. retrieve session/project memory
3. build prompt
4. stream model response
5. route tool calls
6. classify permission risk
7. execute or request approval
8. verify result
9. summarize and save memory

Production adapters should keep the current interfaces and add auth, isolated runners, real MCP transports, secrets manager integration, queue-backed command streaming, and artifact storage.
