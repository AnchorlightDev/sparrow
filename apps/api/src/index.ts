import Fastify from "fastify";
import cors from "@fastify/cors";
import { env } from "./env.js";

const app = Fastify({ logger: true });

await app.register(cors, { origin: true });

app.get("/health", async () => ({ ok: true, service: "api" }));

app.get("/", async () => ({
  name: "Sparrow API",
  version: "0.0.0",
  status: "scaffold",
  message: "Every voice matters."
}));

// Next up (text-first MVP), each wired to @sparrow/db:
//   POST /auth/register, POST /auth/login, POST /auth/logout
//   GET  /workspaces, POST /workspaces
//   GET  /workspaces/:id/channels, POST /channels
//   GET  /channels/:id/messages, POST /channels/:id/messages
//   POST /bot/tokens  (bot API keys)  +  incoming webhooks

try {
  await app.listen({ port: env.API_PORT, host: "0.0.0.0" });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
