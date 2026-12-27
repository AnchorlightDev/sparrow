import type { FastifyInstance } from "fastify";

// The part of an address after the "?" can hold what someone searched for, or the
// code from a link we emailed them, so it never goes in the log. Links for apps and
// calendars hold their secret before the "?", so that part is left out as well.
export const loggable = (url: string) => url.split("?", 1)[0]!.replace(/(hooks\/[^/]*|calendar)\/.+/i, "$1/[hidden]");

export const loggerOptions = {
  serializers: {
    req: (req: { method?: string; url?: string }) => ({ method: req.method, url: loggable(req.url ?? "") })
  }
};

// Fastify's own handler writes the whole address into its message.
export function quietNotFound(app: FastifyInstance): void {
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: "not found" }));
}
