import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  FileJson,
  History,
  MessageSquare,
  Mic,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import {
  deleteSessionRecord,
  getLocalSessionHistory,
  loadSessionHistory,
  subscribeLocalSync,
} from "../lib/clientStore";
import type { InterviewSessionRecord } from "../types";

function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m ${secs}s`;
  }
  if (mins > 0) {
    return `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

function formatSessionDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "Unknown date";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateFileStamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return new Date().toISOString().slice(0, 10);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function buildSessionExportPayload(session: InterviewSessionRecord) {
  return {
    session_id: session.id,
    started_at: session.startedAt,
    ended_at: session.endedAt,
    duration_seconds: session.durationSeconds,
    target_role: session.role,
    experience: session.experience || "",
    total_questions: session.turns.length,
    conversation: session.turns.map((turn) => ({
      timestamp: turn.timestamp,
      interviewer_question: turn.interviewer_question,
      software_answer: turn.software_answer,
      candidate_response: turn.candidate_response || "",
    })),
  };
}

function triggerJsonDownload(filename: string, payload: unknown): void {
  const jsonText = JSON.stringify(payload, null, 2);
  const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SessionHistoryPanel() {
  const [sessions, setSessions] = useState<InterviewSessionRecord[]>(() =>
    getLocalSessionHistory()
  );
  const [loading, setLoading] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadSessionHistory()
      .then((list) => {
        if (!active) return;
        setSessions(list);
        if (list.length > 0) {
          setExpandedIds((prev) =>
            Object.keys(prev).length === 0 ? { [list[0].id]: true } : prev
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const unsub = subscribeLocalSync((msg) => {
      if (msg.type === "session_history_updated" && Array.isArray(msg.sessions)) {
        setSessions(msg.sessions);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleDownloadSessionJson = (session: InterviewSessionRecord) => {
    const stamp = formatDateFileStamp(session.startedAt);
    const filename = `crackpilot-session-${stamp}.json`;
    triggerJsonDownload(filename, buildSessionExportPayload(session));
    setNotice(`Downloaded ${filename} (${session.turns.length} conversation turns).`);
  };

  const handleExportAllJson = () => {
    if (sessions.length === 0) return;
    const stamp = formatDateFileStamp(new Date().toISOString());
    const filename = `crackpilot-all-sessions-${stamp}.json`;
    triggerJsonDownload(filename, {
      exported_at: new Date().toISOString(),
      total_sessions: sessions.length,
      sessions: sessions.map(buildSessionExportPayload),
    });
    setNotice(`Exported all ${sessions.length} sessions to ${filename}.`);
  };

  const handleDeleteSession = async (id: string) => {
    setDeletingId(id);
    setNotice(null);
    try {
      const remaining = await deleteSessionRecord(id);
      setSessions(remaining);
      setNotice("Session deleted from history.");
    } catch {
      setNotice("Could not delete session.");
    } finally {
      setDeletingId(null);
    }
  };

  const totalQuestions = sessions.reduce((sum, s) => sum + s.turns.length, 0);
  const totalSeconds = sessions.reduce(
    (sum, s) => sum + (s.durationSeconds || 0),
    0
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <History className="h-5 w-5 text-[#b4f416]" />
            <h1 className="text-2xl font-bold text-white">Session History</h1>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
            Full chronological transcript of every live Crackpilot interview
            session — capturing interviewer questions, Crackpilot AI answers,
            and your spoken candidate responses.
          </p>
        </div>

        <button
          type="button"
          disabled={sessions.length === 0}
          onClick={handleExportAllJson}
          className="inline-flex items-center gap-2 rounded-full border border-[#b4f416]/45 bg-[#1a2210] px-4 py-2 text-xs font-bold text-[#b4f416] hover:bg-[#232f15] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <FileJson className="h-3.5 w-3.5" />
          <span>Export All JSON</span>
        </button>
      </div>

      {/* Summary KPI Row */}
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-4">
          <p className="text-[11px] font-medium text-zinc-400">
            Recorded Sessions
          </p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-white tabular-nums">
            {sessions.length}
          </p>
        </div>
        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-4">
          <p className="text-[11px] font-medium text-zinc-400">
            Total Questions Logged
          </p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-[#b4f416] tabular-nums">
            {totalQuestions}
          </p>
        </div>
        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-4">
          <p className="text-[11px] font-medium text-zinc-400">
            Total Interview Time
          </p>
          <p className="mt-1.5 font-mono text-2xl font-extrabold text-white tabular-nums">
            {formatDuration(totalSeconds)}
          </p>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl border border-[#b4f416]/35 bg-[#1a2210] px-4 py-2.5 text-xs font-medium text-[#e3fa93]">
          {notice}
        </div>
      )}

      {/* Session List */}
      {loading ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-10 text-center text-xs text-zinc-500">
          Loading recorded interview sessions...
        </div>
      ) : sessions.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-10 text-center space-y-2">
          <History className="mx-auto h-7 w-7 text-zinc-600" />
          <p className="text-sm font-semibold text-zinc-200">
            No interview sessions recorded yet
          </p>
          <p className="mx-auto max-w-md text-xs text-zinc-500">
            Start a live session in Crackpilot Software — every interviewer
            question, AI answer, and candidate spoken reply is logged here
            automatically for review and JSON export.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {sessions.map((session) => {
            const isExpanded = Boolean(expandedIds[session.id]);
            return (
              <div
                key={session.id}
                className="rounded-2xl border border-white/[0.08] bg-[#111111] overflow-hidden"
              >
                {/* Session Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-4 p-5">
                  <button
                    type="button"
                    onClick={() => toggleExpand(session.id)}
                    className="flex items-start gap-3 text-left min-w-0 flex-1 cursor-pointer"
                  >
                    <span className="mt-0.5 flex h-6 w-6 items-center justify-center rounded-lg border border-white/10 bg-[#0a0a0a] text-zinc-400 shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-[#b4f416]" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </span>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-sm font-bold text-white truncate">
                          {session.role}
                        </h2>
                        <span className="rounded border border-[#b4f416]/30 bg-[#b4f416]/10 px-2 py-0.5 font-mono text-[10px] font-bold text-[#b4f416]">
                          {session.turns.length}{" "}
                          {session.turns.length === 1 ? "Question" : "Questions"}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-400 font-mono">
                        <span>{formatSessionDateTime(session.startedAt)}</span>
                        <span className="text-zinc-600">•</span>
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-zinc-500" />
                          {formatDuration(session.durationSeconds)}
                        </span>
                      </div>
                    </div>
                  </button>

                  {/* Actions */}
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleDownloadSessionJson(session)}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[#b4f416] px-3.5 py-1.5 text-[11px] font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Download JSON</span>
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === session.id}
                      onClick={() => void handleDeleteSession(session.id)}
                      className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-[#0a0a0a] px-3 py-1.5 text-[11px] font-semibold text-zinc-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-45"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Delete Session</span>
                    </button>
                  </div>
                </div>

                {/* Expandable Conversation Transcript Viewer */}
                {isExpanded && (
                  <div className="border-t border-white/[0.07] bg-[#0a0a0a] p-5 space-y-4">
                    {session.turns.length === 0 ? (
                      <p className="text-xs text-zinc-500">
                        No questions were recorded during this session.
                      </p>
                    ) : (
                      session.turns.map((turn, idx) => (
                        <div
                          key={turn.id || idx}
                          className="rounded-xl border border-white/[0.07] bg-[#111111] p-4 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-zinc-500">
                            <span className="font-bold text-zinc-300">
                              Turn #{idx + 1}
                            </span>
                            <span>{formatSessionDateTime(turn.timestamp)}</span>
                          </div>

                          {/* 1. Interviewer Question */}
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-400">
                              <MessageSquare className="h-3.5 w-3.5" />
                              <span>Interviewer</span>
                            </div>
                            <p className="text-xs leading-relaxed text-white pl-5">
                              {turn.interviewer_question || "—"}
                            </p>
                          </div>

                          {/* 2. Crackpilot AI Answer */}
                          <div className="space-y-1 border-t border-white/[0.05] pt-2.5">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#b4f416]">
                              <Sparkles className="h-3.5 w-3.5" />
                              <span>Crackpilot AI Answer</span>
                            </div>
                            <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-200 pl-5">
                              {turn.software_answer || "—"}
                            </p>
                          </div>

                          {/* 3. Candidate Spoken Response */}
                          <div className="space-y-1 border-t border-white/[0.05] pt-2.5">
                            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                              <Mic className="h-3.5 w-3.5" />
                              <User className="h-3 w-3" />
                              <span>Candidate Spoken Response</span>
                            </div>
                            <p className="whitespace-pre-wrap text-xs leading-relaxed text-zinc-300 pl-5">
                              {turn.candidate_response
                                ? turn.candidate_response
                                : "No separate spoken reply captured for this turn."}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
