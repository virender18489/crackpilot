import {
  createFirestorePasswordResetToken,
  isFirebaseConfigured,
  triggerFirebasePasswordResetEmail,
  verifyAndResetFirestorePassword,
} from "../api/_firebase.ts";
import {
  EMAIL_NOT_CONFIGURED_ERROR,
  isResetEmailServiceConfigured,
  sendPasswordResetEmail,
} from "./emailHelper.ts";
import {
  createLocalPasswordResetToken,
  resetLocalWorkspacePassword,
} from "./userAuthStore.ts";

export interface ResetServiceResponse {
  status: number;
  payload: Record<string, unknown>;
}

/**
 * Shared handler for POST /api/auth/forgot-password across Express and Vercel.
 */
export async function handleForgotPasswordRequest(params: {
  email?: string;
}): Promise<ResetServiceResponse> {
  const cleanEmail = (params.email || "").trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes("@")) {
    return {
      status: 400,
      payload: { ok: false, error: "Valid email address is required." },
    };
  }

  if (!isResetEmailServiceConfigured()) {
    if (isFirebaseConfigured()) {
      const fbReset = await triggerFirebasePasswordResetEmail(cleanEmail);
      if (fbReset.handled) {
        return {
          status: fbReset.ok ? 200 : fbReset.status,
          payload: fbReset.ok
            ? { ok: true, provider: "firebase-auth", message: fbReset.message }
            : { ok: false, error: fbReset.error },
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

  let tokenLookup:
    | { found: true; rawToken: string; expiresAt: number; name?: string }
    | { found: false } = { found: false };

  if (isFirebaseConfigured()) {
    const fbRes = await createFirestorePasswordResetToken(cleanEmail);
    if (fbRes.handled) {
      tokenLookup = fbRes.found
        ? {
            found: true,
            rawToken: fbRes.rawToken,
            expiresAt: fbRes.expiresAt,
            name: fbRes.name,
          }
        : { found: false };
    } else {
      tokenLookup = createLocalPasswordResetToken(cleanEmail);
    }
  } else {
    tokenLookup = createLocalPasswordResetToken(cleanEmail);
  }

  if (!tokenLookup.found) {
    return {
      status: 404,
      payload: {
        ok: false,
        error: "No account found with this email address.",
      },
    };
  }

  const appUrl = (process.env.APP_URL || "https://crackpilot.vercel.app")
    .trim()
    .replace(/\/+$/, "");
  const resetLink = `${appUrl}/reset-password?token=${tokenLookup.rawToken}&email=${encodeURIComponent(cleanEmail)}`;

  const emailRes = await sendPasswordResetEmail({
    to: cleanEmail,
    resetLink,
    userName: tokenLookup.name,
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
      message: "Password reset link sent to your email. Please check your inbox and spam folder.",
    },
  };
}

/**
 * Shared handler for POST /api/auth/reset-password across Express and Vercel.
 */
export async function handleResetPasswordRequest(params: {
  email?: string;
  token?: string;
  newPassword?: string;
  confirmPassword?: string;
}): Promise<ResetServiceResponse> {
  const cleanEmail = (params.email || "").trim().toLowerCase();
  const rawToken = typeof params.token === "string" ? params.token.trim() : "";
  const newPassword = typeof params.newPassword === "string" ? params.newPassword : "";
  const confirmPassword =
    typeof params.confirmPassword === "string" ? params.confirmPassword : undefined;

  if (!cleanEmail || !cleanEmail.includes("@")) {
    return {
      status: 400,
      payload: { ok: false, error: "Valid email address is required." },
    };
  }
  if (!rawToken) {
    return {
      status: 400,
      payload: { ok: false, error: "Reset token is missing or invalid." },
    };
  }
  if (newPassword.length < 6) {
    return {
      status: 400,
      payload: { ok: false, error: "New password must be at least 6 characters." },
    };
  }
  if (confirmPassword !== undefined && newPassword !== confirmPassword) {
    return {
      status: 400,
      payload: { ok: false, error: "New password and confirm password do not match." },
    };
  }

  if (isFirebaseConfigured()) {
    const fbRes = await verifyAndResetFirestorePassword({
      email: cleanEmail,
      token: rawToken,
      newPassword,
    });
    if (fbRes.handled) {
      return {
        status: fbRes.ok ? 200 : fbRes.status,
        payload: fbRes.ok
          ? { ok: true, message: fbRes.message }
          : { ok: false, error: fbRes.error },
      };
    }
  }

  const localRes = resetLocalWorkspacePassword({
    email: cleanEmail,
    token: rawToken,
    newPassword,
  });
  return {
    status: localRes.ok ? 200 : localRes.status,
    payload: localRes.ok
      ? { ok: true, message: localRes.message }
      : { ok: false, error: localRes.error },
  };
}
