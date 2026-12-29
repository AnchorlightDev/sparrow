// The page other apps read to draw a card for an invite link. nginx sends their
// link readers here, and anybody else who lands on it goes on to the invite.
import { env } from "./env.js";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function invitePreview(code: string, nest: { name: string; description: string | null; bannerUrl: string | null; inviteMessage: string | null } | null): string {
  const app = env.APP_URL.replace(/\/+$/, "");
  const title = nest ? `Join ${nest.name} on Sparrow` : "Sparrow";
  const about = nest ? nest.inviteMessage || nest.description?.trim() || "You have been invited to a nest on Sparrow." : "This invite has expired or was cancelled.";
  const link = `${app}/join/${encodeURIComponent(code)}`;
  const image = nest?.bannerUrl ? { url: env.API_URL.replace(/\/+$/, "") + nest.bannerUrl, width: "900", height: "300" } : { url: `${app}/sparrow-social-card.png`, width: "1200", height: "630" };
  const tags = { "og:type": "website", "og:site_name": "Sparrow", "og:title": title, "og:description": about, "og:url": link, "og:image": image.url, "og:image:width": image.width, "og:image:height": image.height };
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${escape(title)}</title>
<meta name="robots" content="noindex"><meta name="description" content="${escape(about)}"><meta name="theme-color" content="#B7CF72">
${Object.entries(tags).map(([k, v]) => `<meta property="${k}" content="${escape(v)}">`).join("\n")}
<meta name="twitter:card" content="summary_large_image">
<meta http-equiv="refresh" content="0; url=${escape(link)}"></head>
<body><a href="${escape(link)}">${escape(title)}</a></body></html>`;
}
