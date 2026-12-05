import React, { useState } from "react";
import { AlertTriangle, Loader2, ShieldAlert, Trash2, X } from "lucide-react";
import { apiUrl } from "../lib/api";
import type { UserAccount } from "../types";

interface AccountSettingsPanelProps {
  user: UserAccount | null;
  onAccountDeleted: () => void;
}

export function AccountSettingsPanel({
  user,
  onAccountDeleted,
}: AccountSettingsPanelProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [confirmText, setConfirmText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const canConfirmDelete = confirmText.trim() === "DELETE" && !deleting;

  const handleOpenModal = () => {
    setConfirmText("");
    setErrorMsg(null);
    setModalOpen(true);
  };

  const handlePermanentDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canConfirmDelete) return;

    setDeleting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl("/api/account/delete"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE" }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(
          data.error || "Unable to delete your account right now. Please try again."
        );
        setDeleting(false);
        return;
      }

      try {
        window.localStorage.clear();
        window.sessionStorage.clear();
      } catch {
        // Ignore storage errors
      }

      setModalOpen(false);
      onAccountDeleted();
    } catch {
      setErrorMsg("Network error while deleting your account.");
      setDeleting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-8 pb-12">
      {/* Header */}
      <div className="border-b border-white/[0.08] pb-5">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
          Account Settings
        </h1>
        <p className="mt-1.5 text-sm text-neutral-400">
          Manage your CrackPilot account profile and data lifecycle.
        </p>
      </div>

      {/* Account Overview Card */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 sm:p-6 space-y-4">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-neutral-400">
          Account Identity
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="rounded-xl border border-white/[0.06] bg-[#0B0C0E] px-4 py-3">
            <span className="block text-[11px] font-mono uppercase tracking-wider text-neutral-500">
              Full Name
            </span>
            <span className="mt-1 block text-sm font-medium text-white">
              {user?.name || "CrackPilot Member"}
            </span>
          </div>
          <div className="rounded-xl border border-white/[0.06] bg-[#0B0C0E] px-4 py-3">
            <span className="block text-[11px] font-mono uppercase tracking-wider text-neutral-500">
              Email Address
            </span>
            <span className="mt-1 block text-sm font-mono text-neutral-200 truncate">
              {user?.email || "—"}
            </span>
          </div>
        </div>
      </section>

      {/* Danger Zone Card */}
      <section className="rounded-2xl border border-red-500/30 bg-red-950/15 p-5 sm:p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-red-500/15 border border-red-500/30 p-2.5 text-red-400 shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-red-200">Danger Zone</h2>
            <p className="mt-1 text-sm text-neutral-300 leading-relaxed">
              Once you delete your account, there is no going back. All your saved
              resumes, target profiles, knowledge engine notes, interview sessions,
              demo bookings, and active credits will be permanently erased.
            </p>
          </div>
        </div>

        <div className="pt-2 flex justify-start">
          <button
            type="button"
            onClick={handleOpenModal}
            className="inline-flex items-center gap-2 rounded-xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm px-5 py-2.5 transition-colors cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            <span>Delete My Account</span>
          </button>
        </div>
      </section>

      {/* Confirmation Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-account-modal-title"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-500/35 bg-[#121417] p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-red-400">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3
                  id="delete-account-modal-title"
                  className="text-lg font-semibold text-white"
                >
                  Confirm Permanent Deletion
                </h3>
              </div>
              <button
                type="button"
                onClick={() => !deleting && setModalOpen(false)}
                className="text-neutral-400 hover:text-white transition-colors cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-sm text-neutral-300 leading-relaxed">
              This action permanently deletes your CrackPilot account (
              <span className="font-mono text-white">{user?.email}</span>) and all
              associated records. This cannot be undone.
            </p>

            {errorMsg && (
              <div className="rounded-xl border border-red-500/35 bg-red-950/40 px-3.5 py-2.5 text-xs text-red-200">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handlePermanentDelete} className="space-y-4">
              <div>
                <label
                  htmlFor="delete-confirmation-input"
                  className="block text-xs font-medium text-neutral-300 mb-1.5"
                >
                  Type <span className="font-mono font-bold text-red-400">DELETE</span>{" "}
                  below to confirm:
                </label>
                <input
                  id="delete-confirmation-input"
                  type="text"
                  autoComplete="off"
                  value={confirmText}
                  onChange={(e) => setConfirmText(e.target.value)}
                  placeholder="DELETE"
                  className="w-full rounded-xl border border-white/[0.12] bg-[#0B0C0E] px-3.5 py-2.5 text-sm font-mono text-white placeholder:text-neutral-600 focus:border-red-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-1">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => setModalOpen(false)}
                  className="rounded-xl border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] px-4 py-2.5 text-sm font-medium text-neutral-200 transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canConfirmDelete}
                  className="inline-flex items-center gap-2 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-40 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {deleting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Deleting...</span>
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-4 h-4" />
                      <span>Permanently Delete Account</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
