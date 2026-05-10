import Fastify from "fastify";
import cors from "@fastify/cors";
import { config } from "./config.js";
import { agentRoutes } from "./routes/agentRoutes.js";

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });
await app.register(agentRoutes, { prefix: "/api" });

app.listen({ port: config.port, host: "0.0.0.0" }).catch((error) => {
  app.log.error(error);
  process.exit(1);
});
