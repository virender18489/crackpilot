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
