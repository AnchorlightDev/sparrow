import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

const url = process.env.DATABASE_URL ?? "postgres://sparrow:sparrow@localhost:5432/sparrow";

export const client = postgres(url);
export const db = drizzle(client, { schema });
export { schema };
export * from "./schema.js";
export * from "./queries.js";
export * from "./notify.js";
