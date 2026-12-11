export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  API_PORT: Number(process.env.API_PORT ?? 3001),
  DATABASE_URL: process.env.DATABASE_URL ?? "postgres://sparrow:sparrow@localhost:5432/sparrow",
  TOKEN_SECRET: process.env.GATEWAY_TOKEN_SECRET ?? "dev-secret"
};
