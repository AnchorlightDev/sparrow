// Transactional email for Sparrow. Sends through Resend's HTTPS API directly
// (no extra npm dependency). If no RESEND_API_KEY is set, it logs instead so
// local development still surfaces the links. Nothing here phones a third party
// beyond the mail provider the server owner chose.
import { env } from "./env.js";

type SendArgs = { to: string; subject: string; html: string };

export async function sendMail({ to, subject, html }: SendArgs): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.log(`[sparrow:email] no RESEND_API_KEY set - would send to ${to}: ${subject}`);
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ from: env.EMAIL_FROM, to, subject, html })
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    console.error(`[sparrow:email] send failed ${res.status}: ${body}`);
    throw new Error(`email send failed (${res.status})`);
  }
}

function shell(heading: string, lines: string[], cta: { href: string; label: string }): string {
  const body = lines.map((l) => `<p style="margin:0 0 14px;color:#334155;font-size:15px;line-height:1.6">${l}</p>`).join("");
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;padding:32px 0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 10px 40px rgba(2,6,23,0.08)">
      <tr><td style="background:linear-gradient(135deg,#6D43E7,#3B82F6);padding:22px 32px">
        <span style="color:#fff;font-size:18px;font-weight:700;letter-spacing:0.2px">Sparrow</span>
      </td></tr>
      <tr><td style="padding:32px">
        <h1 style="margin:0 0 16px;color:#0b1220;font-size:20px">${heading}</h1>
        ${body}
        <a href="${cta.href}" style="display:inline-block;margin-top:8px;background:#6D43E7;color:#fff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:600;font-size:15px">${cta.label}</a>
        <p style="margin:22px 0 0;color:#94a3b8;font-size:13px;line-height:1.6">If the button does not work, copy this link into your browser:<br>${cta.href}</p>
      </td></tr>
      <tr><td style="padding:18px 32px;background:#f8fafc;color:#94a3b8;font-size:12px">Your people. Your conversations. Your freedom.</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

export function verificationEmail(link: string): { subject: string; html: string } {
  return {
    subject: "Confirm your Sparrow email",
    html: shell("Welcome to Sparrow", [
      "Thanks for creating an account. Confirm your email address to finish setting things up.",
      "This link expires in 24 hours."
    ], { href: link, label: "Confirm email" })
  };
}

export function resetEmail(link: string): { subject: string; html: string } {
  return {
    subject: "Reset your Sparrow password",
    html: shell("Reset your password", [
      "We received a request to reset your Sparrow password. Choose a new one using the button below.",
      "This link expires in 1 hour. If you did not ask for this, you can ignore this email and nothing will change."
    ], { href: link, label: "Reset password" })
  };
}

export function mfaCodeEmail(code: string): { subject: string; html: string } {
  return {
    subject: `Your Sparrow sign-in code: ${code}`,
    html: shell("Your sign-in code", [
      `Use this code to finish signing in: <strong style="font-size:22px;letter-spacing:3px;color:#0b1220">${code}</strong>`,
      "It expires in 10 minutes. If you did not try to sign in, you can ignore this email and consider changing your password."
    ], { href: "https://sparrowapp.au", label: "Open Sparrow" })
  };
}
