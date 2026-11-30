import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, LifeBuoy, Loader2, Send } from "lucide-react";
import { apiUrl } from "../lib/api";
import { getAgentBearerToken } from "../lib/clientStore";
import type { AgentSupportTicketRecord, UserAccount } from "../types";

interface SupportTicketPanelProps {
  user: UserAccount | null;
}

export function SupportTicketPanel({ user }: SupportTicketPanelProps) {
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [tickets, setTickets] = useState<AgentSupportTicketRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAgent = user?.role === "agent";

  const loadTickets = useCallback(async () => {
    setLoading(true);
    try {
      const headers: Record<string, string> = {};
      const agentToken = getAgentBearerToken();
      if (isAgent && agentToken) {
        headers.Authorization = `Bearer ${agentToken}`;
      }
      const endpoint = isAgent
        ? "/api/agent/support"
        : `/api/user/support?email=${encodeURIComponent(user?.email || "")}`;
      const resp = await fetch(apiUrl(endpoint), {
        headers,
        cache: "no-store",
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          ok?: boolean;
          tickets?: AgentSupportTicketRecord[];
        };
        setTickets(data.tickets || []);
      }
    } catch {
      // Keep empty list on network error
    } finally {
      setLoading(false);
    }
  }, [isAgent, user?.email]);

  useEffect(() => {
    void loadTickets();
  }, [loadTickets]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!subject.trim() || !message.trim()) {
      setError("Please enter both a subject and a detailed message.");
      return;
    }
    setSubmitting(true);
    try {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      const agentToken = getAgentBearerToken();
      if (isAgent && agentToken) {
        headers.Authorization = `Bearer ${agentToken}`;
      }
      const endpoint = isAgent ? "/api/agent/support" : "/api/user/support";
      const resp = await fetch(apiUrl(endpoint), {
        method: "POST",
        headers,
        body: JSON.stringify({
          subject: subject.trim(),
          message: message.trim(),
          email: user?.email,
        }),
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        ticket?: AgentSupportTicketRecord;
        error?: string;
      };
      if (!resp.ok || !data.ok) {
        setError(data.error || "Could not submit support ticket.");
        return;
      }
      setSubject("");
      setMessage("");
      setNotice("Support ticket submitted! Our team will respond shortly.");
      if (data.ticket) {
        setTickets((prev) => [data.ticket!, ...prev]);
      } else {
        await loadTickets();
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to submit support ticket."
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-white">Support Ticket</h1>
        <p className="mt-1 text-xs text-zinc-400">
          Need help with sessions, demo keys, billing, or payouts? Raise a
          direct support ticket below.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-6 rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-white">
            <LifeBuoy className="h-4 w-4 text-[#b4f416]" />
            <span>Submit a New Ticket</span>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-zinc-300">
              Subject <span className="text-[#b4f416]">*</span>
            </label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="e.g. Issue with desktop token or payout inquiry"
              className="w-full rounded-xl border border-white/10 bg-[#0d0f12] px-3.5 py-2.5 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-zinc-300">
              Message <span className="text-[#b4f416]">*</span>
            </label>
            <textarea
              rows={5}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Describe your question or issue clearly..."
              className="w-full rounded-xl border border-white/10 bg-[#0d0f12] px-3.5 py-2.5 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </div>

          {error && (
            <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </p>
          )}
          {notice && (
            <div className="flex items-center gap-2 rounded-lg border border-[#b4f416]/40 bg-[#b4f416]/10 px-3 py-2 text-xs text-[#d8fb7a]">
              <CheckCircle2 className="h-4 w-4 text-[#b4f416] shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] px-4 py-2.5 text-xs font-bold text-[#0a0a0a] hover:brightness-105 transition-all cursor-pointer disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Submitting...</span>
              </>
            ) : (
              <>
                <Send className="h-3.5 w-3.5" />
                <span>Submit Support Ticket</span>
              </>
            )}
          </button>
        </form>

        <div className="lg:col-span-6 rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">Your Recent Tickets</h2>
            <span className="font-mono text-[11px] text-zinc-400">
              {tickets.length} total
            </span>
          </div>

          {loading ? (
            <p className="text-xs text-zinc-500">Loading tickets...</p>
          ) : tickets.length === 0 ? (
            <div className="rounded-xl border border-white/[0.06] bg-[#0d0f12] p-6 text-center text-xs text-zinc-500">
              No support tickets raised yet.
            </div>
          ) : (
            <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
              {tickets.map((t) => (
                <div
                  key={t.id}
                  className="rounded-xl border border-white/[0.07] bg-[#0d0f12] p-4 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-semibold text-white">
                      {t.subject}
                    </p>
                    <span className="rounded bg-[#b4f416]/15 px-2 py-0.5 font-mono text-[10px] font-bold text-[#b4f416]">
                      {t.status}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    {t.message}
                  </p>
                  <p className="font-mono text-[10px] text-zinc-500">
                    {new Date(t.createdAt).toLocaleString()}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
