import { useState } from "react";
import { CheckCircle2, Eye, EyeOff, Loader2, AlertCircle } from "lucide-react";
import { apiUrl } from "../lib/api";
import { getAgentBearerToken } from "../lib/clientStore";
import type { UserAccount } from "../types";

interface UpdatePasswordPanelProps {
  user: UserAccount | null;
}

export function UpdatePasswordPanel({ user }: UpdatePasswordPanelProps) {
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");

  const [showOld, setShowOld] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMessage(null);

    if (!oldPassword || !newPassword || !confirmNewPassword) {
      setError(
        "Please fill in Old Password, New Password, and Confirm New Password."
      );
      return;
    }

    if (newPassword.length < 6 || newPassword === oldPassword) {
      setError(
        "New password must be at least 6 characters and different from your old password."
      );
      return;
    }

    if (newPassword !== confirmNewPassword) {
      setError("New password and confirm password do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      const agentToken = getAgentBearerToken();
      if (user?.role === "agent" && agentToken) {
        headers.Authorization = `Bearer ${agentToken}`;
      }

      const resp = await fetch(apiUrl("/api/auth/update-password"), {
        method: "POST",
        headers,
        body: JSON.stringify({
          oldPassword,
          newPassword,
          confirmNewPassword,
        }),
      });

      const data = (await resp.json()) as {
        ok?: boolean;
        message?: string;
        error?: string;
      };

      if (!resp.ok || !data.ok) {
        setError(data.error || "Could not update password.");
        return;
      }

      setOldPassword("");
      setNewPassword("");
      setConfirmNewPassword("");
      setShowOld(false);
      setShowNew(false);
      setShowConfirm(false);
      setSuccessMessage(data.message || "Password updated successfully!");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Network error while updating password."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-11rem)] flex flex-col items-center justify-center py-6 px-2">
      <div className="w-full max-w-[480px] space-y-6">
        {/* Centered Page Header */}
        <div className="text-center space-y-2">
          <h1 className="text-2xl sm:text-[28px] font-bold tracking-tight text-white">
            Update Password
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed">
            Change your account password securely. Please remember your new
            password.
          </p>
        </div>

        {/* Centered Crackpilot Dark Form Card */}
        <form
          onSubmit={handleSubmit}
          noValidate
          className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 sm:p-7 space-y-5 shadow-[0_20px_60px_rgba(0,0,0,0.55)]"
        >
          {/* Field 1 — Old Password */}
          <div className="space-y-2">
            <label
              htmlFor="cp-old-password"
              className="block text-xs font-semibold text-zinc-200"
            >
              Old Password <span className="text-[#b4f416]">*</span>
            </label>
            <div className="relative">
              <input
                id="cp-old-password"
                type={showOld ? "text" : "password"}
                autoComplete="current-password"
                value={oldPassword}
                onChange={(e) => {
                  setOldPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter your current password"
                className="w-full rounded-xl border border-white/10 bg-[#0d0f12] px-4 py-3 pr-11 text-sm text-white placeholder-zinc-500 transition-colors focus:border-[#b4f416] focus:outline-none focus:ring-2 focus:ring-[#b4f416]/20"
              />
              <button
                type="button"
                onClick={() => setShowOld((v) => !v)}
                aria-label={showOld ? "Hide old password" : "Show old password"}
                title={showOld ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer"
              >
                {showOld ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* Field 2 — New Password */}
          <div className="space-y-2">
            <label
              htmlFor="cp-new-password"
              className="block text-xs font-semibold text-zinc-200"
            >
              New Password <span className="text-[#b4f416]">*</span>
            </label>
            <div className="relative">
              <input
                id="cp-new-password"
                type={showNew ? "text" : "password"}
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => {
                  setNewPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter a strong new password (min. 6 characters)"
                className="w-full rounded-xl border border-white/10 bg-[#0d0f12] px-4 py-3 pr-11 text-sm text-white placeholder-zinc-500 transition-colors focus:border-[#b4f416] focus:outline-none focus:ring-2 focus:ring-[#b4f416]/20"
              />
              <button
                type="button"
                onClick={() => setShowNew((v) => !v)}
                aria-label={showNew ? "Hide new password" : "Show new password"}
                title={showNew ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer"
              >
                {showNew ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* Field 3 — Confirm New Password */}
          <div className="space-y-2">
            <label
              htmlFor="cp-confirm-new-password"
              className="block text-xs font-semibold text-zinc-200"
            >
              Confirm New Password <span className="text-[#b4f416]">*</span>
            </label>
            <div className="relative">
              <input
                id="cp-confirm-new-password"
                type={showConfirm ? "text" : "password"}
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(e) => {
                  setConfirmNewPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Re-enter your new password"
                className="w-full rounded-xl border border-white/10 bg-[#0d0f12] px-4 py-3 pr-11 text-sm text-white placeholder-zinc-500 transition-colors focus:border-[#b4f416] focus:outline-none focus:ring-2 focus:ring-[#b4f416]/20"
              />
              <button
                type="button"
                onClick={() => setShowConfirm((v) => !v)}
                aria-label={
                  showConfirm
                    ? "Hide confirm new password"
                    : "Show confirm new password"
                }
                title={showConfirm ? "Hide password" : "Show password"}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-zinc-400 hover:text-zinc-100 transition-colors cursor-pointer"
              >
                {showConfirm ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* Inline Error Feedback */}
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300"
            >
              <AlertCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Inline Success Feedback */}
          {successMessage && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-[#b4f416]/40 bg-[#b4f416]/10 px-3.5 py-2.5 text-xs font-medium text-[#d8fb7a]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#b4f416] mt-0.5" />
              <span>{successMessage}</span>
            </div>
          )}

          {/* Primary Submit CTA */}
          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] px-5 py-3 text-sm font-bold text-[#0a0a0a] transition-all hover:brightness-105 active:scale-[0.99] cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Updating...</span>
              </>
            ) : (
              <span>Update Password</span>
            )}
          </button>
        </form>
      </div>
    </div>
  );
}
