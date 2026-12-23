// Transactional email for Sparrow. Sends through Resend's HTTPS API directly
// (no extra npm dependency). If no RESEND_API_KEY is set, it logs instead so
// local development still surfaces the links. Nothing here phones a third party
// beyond the mail provider the server owner chose.
import { env } from "./env.js";

type SendArgs = { to: string; subject: string; html: string };

export async function sendMail({ to, subject, html }: SendArgs): Promise<void> {
  if (!env.RESEND_API_KEY) {
    console.log(`[sparrow:email] no RESEND_API_KEY set - would send to ${to}: ${subject}`);
    if (env.NODE_ENV !== "production") console.log(`[sparrow:email] its link: ${/href="([^"]+)"/.exec(html)?.[1]}`);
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
  const body = lines.map((l) => `<p style="margin:0 0 14px;color:#C9CAC4;font-size:15px;line-height:1.6">${l}</p>`).join("");
  return `<!doctype html><html><body style="margin:0;background:#101113;padding:32px 0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#202124;border:1px solid #3C3E40;border-radius:16px;overflow:hidden">
      <tr><td style="background:#18191B;border-bottom:1px solid #3C3E40;padding:22px 32px">
        <span style="color:#B5CF72;font-size:18px;font-weight:700;letter-spacing:0.2px">Sparrow</span>
      </td></tr>
      <tr><td style="padding:32px">
        <h1 style="margin:0 0 16px;color:#EDEDE6;font-size:20px">${heading}</h1>
        ${body}
        <a href="${cta.href}" style="display:inline-block;margin-top:8px;background:#B5CF72;color:#18191B;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:600;font-size:15px">${cta.label}</a>
        <p style="margin:22px 0 0;color:#A6A8A4;font-size:13px;line-height:1.6">If the button does not work, copy this link into your browser:<br>${cta.href}</p>
      </td></tr>
      <tr><td style="padding:18px 32px;background:#2B2D31;color:#A6A8A4;font-size:12px">Your people. Your conversations. Your freedom.</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

export function verificationEmail(link: string, username: string): { subject: string; html: string } {
  return {
    subject: "Confirm your Sparrow email",
    html: shell("Welcome to Sparrow", [
      `Thanks for creating the account @${username}. Confirm your email address to finish setting things up.`,
      "This link expires in 24 hours. If you did not create this account, ignore this email and do not press the button."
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

export function securityChangedEmail(what: string): { subject: string; html: string } {
  return {
    subject: "Your Sparrow sign-in was changed",
    html: shell("Your sign-in was changed", [
      what,
      "If this was not you, reset your password now. That also signs out every device."
    ], { href: env.APP_URL, label: "Open Sparrow" })
  };
}

export function accountDeletedEmail(): { subject: string; html: string } {
  return {
    subject: "Your Sparrow account was deleted",
    html: shell("Your account was deleted", [
      "Your Sparrow account, messages and files are gone, as you asked. This cannot be undone.",
      "If you had Songbird, it will not renew. You are welcome back any time with a new account."
    ], { href: env.APP_URL, label: "Open Sparrow" })
  };
}

export function newDeviceEmail(device: string, at: Date, timezone: string | null): { subject: string; html: string } {
  const say = (timeZone: string) => `${at.toLocaleString("en-AU", { dateStyle: "long", timeStyle: "short", timeZone })} (${timeZone.replace(/_/g, " ")} time)`;
  let when: string;
  try { when = say(timezone || "UTC"); } catch { when = say("UTC"); }
  return {
    subject: "New sign-in to your Sparrow account",
    html: shell("New sign-in to your account", [
      `Someone signed in to your account with <strong>${device}</strong> on ${when}. We had not seen this device on your account before.`,
      "If this was you, there is nothing to do.",
      "If it was not you, choose Forgot password on the log in page to set a new password. That also signs out every device."
    ], { href: `${env.APP_URL}/login`, label: "Open Sparrow" })
  };
}

export function mfaCodeEmail(code: string): { subject: string; html: string } {
  return {
    subject: `Your Sparrow sign-in code: ${code}`,
    html: shell("Your sign-in code", [
      `Use this code to finish signing in: <strong style="font-size:22px;letter-spacing:3px;color:#B5CF72">${code}</strong>`,
      "It expires in 10 minutes. If you did not try to sign in, you can ignore this email and consider changing your password."
    ], { href: env.APP_URL, label: "Open Sparrow" })
  };
}
