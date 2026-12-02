import crypto from "crypto";
import {
  dispatchFirebaseResetOobEmail,
  getFirestoreSuperAdminConfig,
  isFirebaseConfigured,
  saveFirestoreSuperAdminResetToken,
  verifyAndSaveFirestoreSuperAdminPassword,
  verifyFirestoreSuperAdminPassword,
} from "../api/_firebase.ts";
import {
  OWNER_ADMIN_EMAIL,
  isAuthorizedAdminEmail,
  saveLocalSuperAdminResetToken,
  verifyAdminCredentials,
  verifyAndSaveLocalSuperAdminPassword,
} from "./adminStore.ts";
import {
  EMAIL_NOT_CONFIGURED_ERROR,
  isResetEmailServiceConfigured,
  sendPasswordResetEmail,
} from "./emailHelper.ts";

const SUPER_ADMIN_RESET_TTL_MS = 30 * 60 * 1000;

export interface AdminResetServiceResult {
  status: number;
  payload: Record<string, unknown>;
}

function collectAllowedSuperAdminIdentifiers(
  firestoreEmail?: string | null
): string[] {
  const candidates = [
    process.env.SUPER_ADMIN_EMAIL,
    process.env.ADMIN_EMAIL,
    process.env.ADMIN_USERNAME,
    OWNER_ADMIN_EMAIL,
    firestoreEmail || undefined,
  ];
  return Array.from(
    new Set(
      candidates
        .map((c) => (c || "").trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

async function isAuthorizedSuperAdminEmailAsync(email: string): Promise<boolean> {
  const clean = email.trim().toLowerCase();
  if (!clean) return false;
  if (isAuthorizedAdminEmail(clean)) return true;
  if (isFirebaseConfigured()) {
    const fsCfg = await getFirestoreSuperAdminConfig();
    if (fsCfg?.email && fsCfg.email.trim().toLowerCase() === clean) {
      return true;
    }
  }
  return false;
}

/**
 * Verifies Super Admin login credentials, prioritizing custom reset passwordHash
 * stored in Firestore `config/super_admin` before falling back to env/local credentials.
 */
export async function verifyAdminCredentialsWithFirestore(
  identifier: string,
  password: string
): Promise<{ valid: boolean; subject: string }> {
  if (isFirebaseConfigured()) {
    const allowedIdentifiers = collectAllowedSuperAdminIdentifiers();
    const fbCheck = await verifyFirestoreSuperAdminPassword({
      identifier,
      password,
      allowedIdentifiers,
    });
    if (fbCheck.hasCustomHash) {
      return {
        valid: fbCheck.valid,
        subject: fbCheck.subject,
      };
    }
  }

  return verifyAdminCredentials(identifier, password);
}

/**
 * Shared handler for POST /api/admin/forgot-password across Express and Vercel.
 */
export async function handleAdminForgotPasswordRequest(params: {
  email?: string;
}): Promise<AdminResetServiceResult> {
  const cleanEmail = (params.email || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    return {
      status: 400,
      payload: { ok: false, error: "Valid Super Admin email address is required." },
    };
  }

  const authorized = await isAuthorizedSuperAdminEmailAsync(cleanEmail);
  if (!authorized) {
    return {
      status: 403,
      payload: {
        ok: false,
        error: "Unauthorized: This email is not registered as Super Admin.",
      },
    };
  }

  const rawToken = crypto.randomBytes(32).toString("hex");
  const resetTokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
  const resetTokenExpiresAt = Date.now() + SUPER_ADMIN_RESET_TTL_MS;

  if (isFirebaseConfigured()) {
    await saveFirestoreSuperAdminResetToken({
      email: cleanEmail,
      resetTokenHash,
      resetTokenExpiresAt,
    });
  }
  saveLocalSuperAdminResetToken({
    email: cleanEmail,
    resetTokenHash,
    resetTokenExpiresAt,
  });

  if (isResetEmailServiceConfigured()) {
    const appUrl = (process.env.APP_URL || "https://crackpilot.vercel.app")
      .trim()
      .replace(/\/+$/, "");
    const resetLink = `${appUrl}/admin?resetToken=${rawToken}&email=${encodeURIComponent(cleanEmail)}`;

    const emailRes = await sendPasswordResetEmail({
      to: cleanEmail,
      resetLink,
      userName: "Super Admin",
      subject: "Reset your Crackpilot Super Admin password",
      heading: "Reset Super Admin password",
    });
    if (!emailRes.ok) {
      return {
        status: emailRes.status,
        payload: { ok: false, error: emailRes.error },
      };
    }
    return {
      status: 200,
      payload: {
        ok: true,
        provider: emailRes.provider,
        message: "Super Admin password reset link sent to your email.",
      },
    };
  }

  if (isFirebaseConfigured()) {
    const fbOob = await dispatchFirebaseResetOobEmail(cleanEmail, "Super Admin");
    if (fbOob.handled) {
      return {
        status: fbOob.ok ? 200 : fbOob.status,
        payload: fbOob.ok
          ? {
              ok: true,
              provider: "firebase-auth",
              message: "Super Admin password reset email dispatched via Firebase Authentication.",
            }
          : { ok: false, error: fbOob.error },
      };
    }
  }

  console.error("[AUTH_RESET_EMAIL_ERROR]", new Error(EMAIL_NOT_CONFIGURED_ERROR));
  return {
    status: 503,
    payload: {
      ok: false,
      error: EMAIL_NOT_CONFIGURED_ERROR,
    },
  };
}

/**
 * Shared handler for POST /api/admin/reset-password across Express and Vercel.
 */
export async function handleAdminResetPasswordRequest(params: {
  email?: string;
  token?: string;
  newPassword?: string;
  confirmPassword?: string;
}): Promise<
  AdminResetServiceResult & { resetEmail?: string }
> {
  const cleanEmail = (params.email || "").trim().toLowerCase();
  const rawToken = typeof params.token === "string" ? params.token.trim() : "";
  const newPassword = typeof params.newPassword === "string" ? params.newPassword : "";
  const confirmPassword =
    typeof params.confirmPassword === "string" ? params.confirmPassword : undefined;

  if (!cleanEmail || !cleanEmail.includes("@")) {
    return {
      status: 400,
      payload: { ok: false, error: "Valid Super Admin email address is required." },
    };
  }

  const authorized = await isAuthorizedSuperAdminEmailAsync(cleanEmail);
  if (!authorized) {
    return {
      status: 403,
      payload: {
        ok: false,
        error: "Unauthorized: This email is not registered as Super Admin.",
      },
    };
  }

  if (!rawToken) {
    return {
      status: 400,
      payload: { ok: false, error: "Admin reset token is missing or invalid." },
    };
  }

  if (newPassword.length < 8) {
    return {
      status: 400,
      payload: {
        ok: false,
        error: "New Super Admin password must be at least 8 characters.",
      },
    };
  }

  if (confirmPassword !== undefined && newPassword !== confirmPassword) {
    return {
      status: 400,
      payload: { ok: false, error: "New password and confirm password do not match." },
    };
  }

  if (isFirebaseConfigured()) {
    const fbRes = await verifyAndSaveFirestoreSuperAdminPassword({
      email: cleanEmail,
      token: rawToken,
      newPassword,
    });
    if (fbRes.handled) {
      if (!fbRes.ok) {
        return {
          status: fbRes.status,
          payload: { ok: false, error: fbRes.error },
        };
      }
      // Keep local fallback store aligned too when running Express locally
      try {
        verifyAndSaveLocalSuperAdminPassword({
          email: cleanEmail,
          token: rawToken,
          newPassword,
        });
      } catch {
        // Ignore if local reset record wasn't persisted in serverless read-only fs
      }
      return {
        status: 200,
        resetEmail: fbRes.email,
        payload: {
          ok: true,
          subject: fbRes.email,
          message: "Super Admin password updated successfully.",
        },
      };
    }
  }

  const localRes = verifyAndSaveLocalSuperAdminPassword({
    email: cleanEmail,
    token: rawToken,
    newPassword,
  });
  if (!localRes.ok) {
    return {
      status: localRes.status,
      payload: { ok: false, error: localRes.error },
    };
  }
  return {
    status: 200,
    resetEmail: localRes.email,
    payload: {
      ok: true,
      subject: localRes.email,
      message: "Super Admin password updated successfully.",
    },
  };
}
