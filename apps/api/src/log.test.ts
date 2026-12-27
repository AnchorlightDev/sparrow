import Fastify from "fastify";
import { expect, it } from "vitest";
import { loggable, loggerOptions, quietNotFound } from "./log";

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

it("keeps the secret in app and calendar links out of the log", () => {
  expect(loggable("/hooks/0b7c/top-secret")).toBe("/hooks/0b7c/[hidden]");
  expect(loggable("/api//hooks/0b7c/top-secret/extra?x=1")).toBe("/api//hooks/0b7c/[hidden]");
  expect(loggable("/calendar/top-secret.ics")).toBe("/calendar/[hidden]");
  expect(loggable("/events/calendar")).toBe("/events/calendar");
});
