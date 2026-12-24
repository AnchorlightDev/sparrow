import type { FastifyInstance } from "fastify";

// The part of an address after the "?" can hold what someone searched for, or the
// code from a link we emailed them, so it never goes in the log.
export const withoutQuery = (url: string) => url.split("?", 1)[0]!;

export const loggerOptions = {
  serializers: {
    req: (req: { method?: string; url?: string }) => ({ method: req.method, url: withoutQuery(req.url ?? "") })
  }
};

// Fastify's own handler writes the whole address into its message.
export function quietNotFound(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "not found" }));
}
