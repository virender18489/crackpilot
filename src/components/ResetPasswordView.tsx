import { useMemo, useState } from "react";
import { ArrowLeft, CheckCircle2, KeyRound } from "lucide-react";
import { confirmPasswordReset } from "../lib/clientStore";

interface ResetPasswordViewProps {
  onBackHome: () => void;
  onGoLogin: () => void;
}

export function ResetPasswordView({
  onBackHome,
  onGoLogin,
}: ResetPasswordViewProps) {
  const { token, email: initialEmail } = useMemo(() => {
    if (typeof window === "undefined") {
      return { token: "", email: "" };
    }
    const params = new URLSearchParams(window.location.search || "");
    return {
      token: (params.get("token") || "").trim(),
      email: (params.get("email") || "").trim(),
    };
  }, []);

  const [email, setEmail] = useState(initialEmail);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  const missingToken = !token;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!token) {
      setError("Reset token is missing from this link. Please request a new password reset.");
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setError("Please enter the email address for your Crackpilot account.");
      return;
    }
    if (newPassword.length < 6) {
      setError("New password must be at least 6 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirm password do not match.");
      return;
    }

    setSubmitting(true);
    try {
      const result = await confirmPasswordReset({
        email: email.trim(),
        token,
        newPassword,
        confirmPassword,
      });
      setDoneMessage(result.message);
      window.setTimeout(() => {
        onGoLogin();
      }, 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reset password.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen bg-[#09090b] text-white flex flex-col justify-between px-5 py-8 selection:bg-[#a3e635] selection:text-[#09090b]"
      style={{
        background:
          "radial-gradient(ellipse 60% 60% at 50% 0%, rgba(163, 230, 53, 0.10), rgba(9, 9, 11, 1) 68%)",
      }}
    >
      <div className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-2 text-sm font-bold tracking-tight text-white cursor-pointer"
        >
          <span className="flex h-6 w-6 items-center justify-center rounded-[5px] bg-[#a3e635] text-xs font-extrabold text-[#09090b]">
            C
          </span>
          <span>crackpilot</span>
        </button>

        <button
          type="button"
          onClick={onGoLogin}
          className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white transition-colors cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Sign In</span>
        </button>
      </div>

      <main className="mx-auto w-full max-w-[430px] py-10">
        <div className="rounded-2xl border border-white/[0.08] bg-[#0c0d10]/95 p-7 sm:p-8 shadow-2xl space-y-6">
          <div className="space-y-1.5">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#a3e635]/30 bg-[#a3e635]/10 text-[#a3e635] mb-2">
              <KeyRound className="h-5 w-5" />
            </div>
            <h1 className="text-[26px] font-extrabold tracking-tight text-white leading-tight">
              Set a new password
            </h1>
            <p className="text-sm text-zinc-400">
              Choose a strong password to regain access to your Crackpilot workspace.
            </p>
          </div>

          {doneMessage ? (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#a3e635]/35 bg-[#a3e635]/10 p-4 flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-[#a3e635] shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs leading-relaxed">
                  <p className="font-semibold text-white">Password reset complete</p>
                  <p className="text-zinc-300">{doneMessage} Redirecting to Sign In...</p>
                </div>
              </div>
              <button
                type="button"
                onClick={onGoLogin}
                className="w-full rounded-xl bg-[#a3e635] hover:bg-[#bef264] py-3 text-sm font-bold text-[#09090b] transition-colors cursor-pointer"
              >
                Continue to Sign In
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {missingToken && (
                <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
                  Reset token missing from URL. Please open the exact link sent to your email or request a new reset link on Sign In.
                </p>
              )}

              <label className="block space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-zinc-300">
                  Account Email
                </span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full rounded-xl border border-white/10 bg-[#09090b] px-4 py-3 text-sm text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none transition-colors"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-zinc-300">
                  New Password
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="At least 6 characters"
                  className="w-full rounded-xl border border-white/10 bg-[#09090b] px-4 py-3 text-sm text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none transition-colors"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="block text-[11px] font-semibold uppercase tracking-[0.06em] text-zinc-300">
                  Confirm Password
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter new password"
                  className="w-full rounded-xl border border-white/10 bg-[#09090b] px-4 py-3 text-sm text-white placeholder-zinc-500 focus:border-[#a3e635] focus:outline-none transition-colors"
                />
              </label>

              {error && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-300">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting || missingToken}
                className="w-full rounded-xl bg-[#a3e635] hover:bg-[#bef264] py-3.5 text-sm font-bold text-[#09090b] transition-colors cursor-pointer disabled:opacity-50"
              >
                {submitting ? "Updating Password..." : "Reset Password"}
              </button>
            </form>
          )}
        </div>
      </main>

      <div className="h-4" />
    </div>
  );
}
