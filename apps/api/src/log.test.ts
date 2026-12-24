import Fastify from "fastify";
import { expect, it } from "vitest";
import { loggerOptions, quietNotFound } from "./log";

it("keeps searches and emailed codes out of the log", async () => {
  const lines: string[] = [];
  const app = Fastify({ logger: { ...loggerOptions, stream: { write: (line: string) => { lines.push(line); } } } });
  quietNotFound(app);
  app.get("/search", async () => ({ ok: true }));
  app.get("/broken", async () => { throw new Error("oops"); });
  for (const path of ["/search", "/broken", "/missing"]) await app.inject(`${path}?q=private-words&token=secret-code`);
  await app.close();
  const log = lines.join("");
  for (const path of ["/search", "/broken", "/missing"]) expect(log).toContain(`"url":"${path}"`);
  expect(log).not.toMatch(/private-words|secret-code/);
});
