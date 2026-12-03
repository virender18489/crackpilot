import nodemailer from "nodemailer";

export const EMAIL_NOT_CONFIGURED_ERROR =
  "Email service not configured on server. Add SMTP_USER/SMTP_PASS or RESEND_API_KEY in Vercel.";

export interface SendPasswordResetEmailParams {
  to: string;
  resetLink: string;
  userName?: string;
  subject?: string;
  heading?: string;
}

export type SendEmailResult =
  | { ok: true; provider: "resend" | "smtp" }
  | { ok: false; status: number; error: string };

export function isResetEmailServiceConfigured(): boolean {
  const resendKey = (process.env.RESEND_API_KEY || "").trim();
  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  return Boolean(resendKey || (smtpUser && smtpPass));
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildResetEmailHtml(params: SendPasswordResetEmailParams): string {
  const safeName = escapeHtml(params.userName?.trim() || "there");
  const safeLink = escapeHtml(params.resetLink);
  const safeHeading = escapeHtml(params.heading?.trim() || "Reset your password");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeHeading}</title>
</head>
<body style="margin:0;padding:24px;background-color:#050709;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e4e4e7;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background-color:#09090b;border:1px solid #27272a;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:28px 28px 20px 28px;border-bottom:1px solid #18181b;">
        <table role="presentation" cellspacing="0" cellpadding="0">
          <tr>
            <td style="width:28px;height:28px;background-color:#a3e635;border-radius:6px;text-align:center;vertical-align:middle;font-weight:800;font-size:14px;color:#09090b;">
              C
            </td>
            <td style="padding-left:10px;font-size:16px;font-weight:700;color:#ffffff;letter-spacing:-0.02em;">
              crackpilot
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <h1 style="margin:0 0 12px 0;font-size:22px;font-weight:700;color:#ffffff;">${safeHeading}</h1>
        <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#a1a1aa;">
          Hi ${safeName}, we received a request to reset your Crackpilot account password. Click the button below to choose a new password.
        </p>
        <p style="margin:24px 0;">
          <a href="${safeLink}" style="display:inline-block;background-color:#a3e635;color:#09090b;text-decoration:none;font-weight:700;font-size:14px;padding:12px 24px;border-radius:10px;">
            Reset Password
          </a>
        </p>
        <p style="margin:0 0 12px 0;font-size:12px;line-height:1.6;color:#71717a;">
          This link expires in <strong>30 minutes</strong>. If you did not request a password reset, you can safely ignore this email.
        </p>
        <p style="margin:16px 0 0 0;font-size:11px;line-height:1.5;color:#52525b;word-break:break-all;">
          Or paste this link in your browser:<br />
          <a href="${safeLink}" style="color:#a3e635;text-decoration:underline;">${safeLink}</a>
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Sends a transactional password-reset email using Resend API or Nodemailer SMTP.
 */
export async function sendPasswordResetEmail(
  params: SendPasswordResetEmailParams
): Promise<SendEmailResult> {
  const resendApiKey = (process.env.RESEND_API_KEY || "").trim();
  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const html = buildResetEmailHtml(params);
  const subject = params.subject?.trim() || "Reset your Crackpilot password";
  const text = `${subject} (valid for 30 minutes):\n${params.resetLink}`;

  if (resendApiKey) {
    const from =
      (process.env.EMAIL_FROM || "").trim() || "CrackPilot <onboarding@resend.dev>";
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [params.to],
          subject,
          html,
          text,
        }),
      });
      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        const providerErr = new Error(
          `Resend email delivery failed (${response.status}): ${errBody.slice(0, 200)}`
        );
        console.error("[AUTH_RESET_EMAIL_ERROR]", providerErr);
        return {
          ok: false,
          status: 502,
          error: "Failed to send reset email via email provider.",
        };
      }
      return { ok: true, provider: "resend" };
    } catch (err) {
      console.error("[AUTH_RESET_EMAIL_ERROR]", err);
      return {
        ok: false,
        status: 502,
        error: "Failed to connect to email delivery provider.",
      };
    }
  }

  if (smtpUser && smtpPass) {
    const host = (process.env.SMTP_HOST || "").trim() || "smtp.gmail.com";
    const port = Number(process.env.SMTP_PORT || 465);
    const secure = Number.isFinite(port) ? port === 465 : true;
    const from =
      (process.env.EMAIL_FROM || "").trim() || `CrackPilot <${smtpUser}>`;

    try {
      const transporter = nodemailer.createTransport({
        host,
        port: Number.isFinite(port) ? port : 465,
        secure,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });
      await transporter.sendMail({
        from,
        to: params.to,
        subject,
        html,
        text,
      });
      return { ok: true, provider: "smtp" };
    } catch (err) {
      console.error("[AUTH_RESET_EMAIL_ERROR]", err);
      return {
        ok: false,
        status: 502,
        error: "Failed to send reset email via SMTP server.",
      };
    }
  }

  console.error("[AUTH_RESET_EMAIL_ERROR]", new Error(EMAIL_NOT_CONFIGURED_ERROR));
  return {
    ok: false,
    status: 503,
    error: EMAIL_NOT_CONFIGURED_ERROR,
  };
}

// =========================================================================
// Account Lockout Security Alert Email (5 Failed Password Attempts)
// =========================================================================
export interface SendSecurityLockoutAlertParams {
  to: string;
  userName?: string;
  accountScope: "user" | "agent" | "admin";
  failedAttempts: number;
  lockedMinutes: number;
  attemptedAtIso: string;
  maskedIp: string;
  deviceSummary: string;
  unlockLink: string;
  resetPasswordLink: string;
}

type SecurityAlertTestHook = (
  params: SendSecurityLockoutAlertParams
) => void | Promise<void>;

let securityAlertEmailTestHook: SecurityAlertTestHook | null = null;

export function setSecurityAlertEmailTestHook(
  hook: SecurityAlertTestHook | null
): void {
  securityAlertEmailTestHook = hook;
}

function buildSecurityLockoutEmailHtml(
  params: SendSecurityLockoutAlertParams
): string {
  const safeName = escapeHtml(params.userName?.trim() || "Account Owner");
  const safeRoleLabel =
    params.accountScope === "admin"
      ? "Super Admin"
      : params.accountScope === "agent"
        ? "Referral Agent"
        : "Candidate";
  const safeTime = escapeHtml(params.attemptedAtIso);
  const safeIp = escapeHtml(params.maskedIp);
  const safeDevice = escapeHtml(params.deviceSummary);
  const safeUnlockLink = escapeHtml(params.unlockLink);
  const safeResetLink = escapeHtml(params.resetPasswordLink);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Security Alert: Account Temporarily Locked</title>
</head>
<body style="margin:0;padding:24px;background-color:#050709;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e4e4e7;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;margin:0 auto;background-color:#09090b;border:1px solid #3f3f46;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;border-bottom:1px solid #27272a;background-color:#111114;">
        <table role="presentation" cellspacing="0" cellpadding="0">
          <tr>
            <td style="width:28px;height:28px;background-color:#ef4444;border-radius:6px;text-align:center;vertical-align:middle;font-weight:800;font-size:14px;color:#ffffff;">
              !
            </td>
            <td style="padding-left:10px;font-size:16px;font-weight:700;color:#ffffff;letter-spacing:-0.02em;">
              crackpilot Security Shield
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <h1 style="margin:0 0 12px 0;font-size:21px;font-weight:700;color:#ffffff;">
          Your ${safeRoleLabel} account was temporarily locked
        </h1>
        <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#a1a1aa;">
          Hi ${safeName}, we detected <strong style="color:#f87171;">${params.failedAttempts} consecutive failed password attempts</strong> on your Crackpilot account and automatically locked sign-in for <strong>${params.lockedMinutes} minutes</strong> to protect your data.
        </p>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:18px 0;background-color:#121318;border:1px solid #27272a;border-radius:12px;">
          <tr>
            <td style="padding:14px 16px;font-size:13px;line-height:1.7;color:#d4d4d8;">
              <div><strong style="color:#a1a1aa;">Time (UTC):</strong> ${safeTime}</div>
              <div><strong style="color:#a1a1aa;">Masked IP:</strong> ${safeIp}</div>
              <div><strong style="color:#a1a1aa;">Device / Client:</strong> ${safeDevice}</div>
              <div><strong style="color:#a1a1aa;">Account Type:</strong> ${safeRoleLabel}</div>
            </td>
          </tr>
        </table>

        <p style="margin:0 0 12px 0;font-size:13px;line-height:1.6;color:#a1a1aa;">
          <strong>Was this you?</strong> Click below to verify ownership and immediately unlock your account:
        </p>
        <p style="margin:18px 0;">
          <a href="${safeUnlockLink}" style="display:inline-block;background-color:#a3e635;color:#09090b;text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:10px;margin-right:10px;">
            Verify &amp; Unlock Account
          </a>
          <a href="${safeResetLink}" style="display:inline-block;background-color:#18181b;color:#ffffff;border:1px solid #3f3f46;text-decoration:none;font-weight:600;font-size:14px;padding:11px 20px;border-radius:10px;">
            Reset Password
          </a>
        </p>

        <p style="margin:14px 0 0 0;font-size:12px;line-height:1.6;color:#71717a;">
          If this was <strong>not</strong> you, do not unlock the account—click <strong>Reset Password</strong> immediately to secure your credentials. This one-click unlock link expires in ${params.lockedMinutes} minutes.
        </p>
        <p style="margin:14px 0 0 0;font-size:11px;line-height:1.5;color:#52525b;word-break:break-all;">
          Unlock URL: <a href="${safeUnlockLink}" style="color:#a3e635;">${safeUnlockLink}</a>
        </p>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendSecurityLockoutAlertEmail(
  params: SendSecurityLockoutAlertParams
): Promise<SendEmailResult> {
  if (securityAlertEmailTestHook) {
    try {
      await securityAlertEmailTestHook(params);
    } catch (err) {
      console.warn("[SECURITY_ALERT_TEST_HOOK_ERROR]", err);
    }
    return { ok: true, provider: "resend" };
  }

  const resendApiKey = (process.env.RESEND_API_KEY || "").trim();
  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const subject =
    params.accountScope === "admin"
      ? "Security Alert: Crackpilot Super Admin Account Locked (5 Failed Attempts)"
      : "Security Alert: Crackpilot Account Locked After 5 Failed Login Attempts";
  const html = buildSecurityLockoutEmailHtml(params);
  const text = [
    `Security Alert: Your Crackpilot account was temporarily locked for ${params.lockedMinutes} minutes after ${params.failedAttempts} consecutive failed password attempts.`,
    `Time (UTC): ${params.attemptedAtIso}`,
    `Masked IP: ${params.maskedIp}`,
    `Device: ${params.deviceSummary}`,
    ``,
    `Verify & Unlock Account: ${params.unlockLink}`,
    `Reset Password: ${params.resetPasswordLink}`,
  ].join("\n");

  if (resendApiKey) {
    const from =
      (process.env.EMAIL_FROM || "").trim() || "CrackPilot Security <onboarding@resend.dev>";
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from,
          to: [params.to],
          subject,
          html,
          text,
        }),
      });
      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        console.error(
          "[SECURITY_ALERT_EMAIL_ERROR]",
          `Resend ${response.status}: ${errBody.slice(0, 160)}`
        );
        return {
          ok: false,
          status: 502,
          error: "Failed to send security alert email via provider.",
        };
      }
      return { ok: true, provider: "resend" };
    } catch (err) {
      console.error("[SECURITY_ALERT_EMAIL_ERROR]", err);
      return {
        ok: false,
        status: 502,
        error: "Failed to connect to email provider.",
      };
    }
  }

  if (smtpUser && smtpPass) {
    const host = (process.env.SMTP_HOST || "").trim() || "smtp.gmail.com";
    const port = Number(process.env.SMTP_PORT || 465);
    const secure = Number.isFinite(port) ? port === 465 : true;
    const from =
      (process.env.EMAIL_FROM || "").trim() || `CrackPilot Security <${smtpUser}>`;

    try {
      const transporter = nodemailer.createTransport({
        host,
        port: Number.isFinite(port) ? port : 465,
        secure,
        auth: {
          user: smtpUser,
          pass: smtpPass,
        },
      });
      await transporter.sendMail({
        from,
        to: params.to,
        subject,
        html,
        text,
      });
      return { ok: true, provider: "smtp" };
    } catch (err) {
      console.error("[SECURITY_ALERT_EMAIL_ERROR]", err);
      return {
        ok: false,
        status: 502,
        error: "Failed to send security alert email via SMTP.",
      };
    }
  }

  console.warn(
    "[SECURITY_ALERT_EMAIL_SKIPPED] Email provider not configured; lockout enforced without outbound email."
  );
  return {
    ok: false,
    status: 503,
    error: EMAIL_NOT_CONFIGURED_ERROR,
  };
}

