import { tokenSecret } from "@sparrow/shared/token";

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? "development",
  API_PORT: Number(process.env.API_PORT ?? 3001),
  DATABASE_URL: process.env.DATABASE_URL ?? "postgres://sparrow:sparrow@localhost:5432/sparrow",
  TOKEN_SECRET: tokenSecret(),
  // Where uploaded files are kept. In production, put this on a persistent volume.
  UPLOAD_DIR: process.env.UPLOAD_DIR ?? "./data/uploads",
  // Public URLs used to build email links.
  API_URL: process.env.API_URL ?? "http://localhost:3001",
  APP_URL: process.env.APP_URL ?? "http://localhost:5173",
  // Email (Resend). Empty key = dev mode, links are logged instead of sent.
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "",
  EMAIL_FROM: process.env.EMAIL_FROM ?? "onboarding@resend.dev",
  // Paying for Songbird (Stripe). All three are needed, or Songbird is not on sale.
  STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY ?? "",
  STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET ?? "",
  STRIPE_PRICE_ID: process.env.STRIPE_PRICE_ID ?? "",
  // Comma-separated emails auto-promoted to admin on login.
  ADMIN_EMAILS: (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean)
};
