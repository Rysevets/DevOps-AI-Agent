import Fastify from "fastify";
import cors from "@fastify/cors";
import { config } from "./config.js";
import { agentRoutes } from "./routes/agentRoutes.js";

const app = Fastify({ logger: true });
await app.register(cors, { origin: true });
if (config.desktopMode) {
  if (config.host !== "127.0.0.1") {
    throw new Error(`Desktop mode refuses to bind API to ${config.host}; expected 127.0.0.1`);
  }
  app.addHook("onRequest", async (request, reply) => {
    if (request.url === "/api/health") return;
    const token = request.headers["x-local-auth-token"];
    if (!config.localAuthToken || token !== config.localAuthToken) {
      return reply.code(401).send({ ok: false, error: "Desktop local auth token is required" });
    }
  });
}
await app.register(agentRoutes, { prefix: "/api" });

app.listen({ port: config.port, host: config.host }).catch((error) => {
  app.log.error(error);
  process.exit(1);
});
