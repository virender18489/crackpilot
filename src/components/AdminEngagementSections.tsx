import React, { useCallback, useEffect, useState } from "react";
import {
  Calendar,
  Check,
  Eye,
  EyeOff,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Star,
  Trash2,
} from "lucide-react";
import { apiUrl } from "../lib/api";
import type {
  DemoBookingRecord,
  DemoBookingStatus,
  SessionReviewRecord,
} from "../types";

const ADMIN_CSRF_HEADER = { "X-Requested-With": "CrackpilotAdmin" };

function formatDateTimeShort(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  } catch {
    return iso;
  }
}

function formatDmyDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : iso;
}

// =========================================================================
// Super Admin: Customer Reviews Moderation
// =========================================================================

export function AdminReviewsSection() {
  const [reviews, setReviews] = useState<SessionReviewRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "live" | "hidden">("all");
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadReviews = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/reviews"), {
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        reviews?: SessionReviewRecord[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || "Failed to load customer reviews.");
      } else {
        setReviews(Array.isArray(data.reviews) ? data.reviews : []);
      }
    } catch {
      setErrorMsg("Network error loading customer reviews.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadReviews();
  }, [loadReviews]);

  const handleToggleHomepage = async (rev: SessionReviewRecord) => {
    setBusyId(rev.id);
    setErrorMsg(null);
    const currentlyPublished =
      rev.published !== false && rev.showOnHomepage && rev.isApproved;
    const nextLive = !currentlyPublished;
    try {
      const res = await fetch(
        apiUrl(`/api/admin/reviews/${encodeURIComponent(rev.id)}`),
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...ADMIN_CSRF_HEADER,
          },
          body: JSON.stringify({
            published: nextLive,
            showOnHomepage: nextLive,
            isApproved: nextLive,
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        review?: SessionReviewRecord;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.review) {
        setErrorMsg(data.error || "Failed to update review visibility.");
      } else {
        setReviews((prev) =>
          prev.map((item) => (item.id === rev.id ? data.review! : item))
        );
      }
    } catch {
      setErrorMsg("Network error updating review.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteReview = async (rev: SessionReviewRecord) => {
    setBusyId(rev.id);
    setErrorMsg(null);
    try {
      const res = await fetch(
        apiUrl(`/api/admin/reviews/${encodeURIComponent(rev.id)}`),
        {
          method: "DELETE",
          credentials: "include",
          headers: ADMIN_CSRF_HEADER,
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || "Failed to delete review.");
      } else {
        setReviews((prev) => prev.filter((item) => item.id !== rev.id));
      }
    } catch {
      setErrorMsg("Network error deleting review.");
    } finally {
      setBusyId(null);
    }
  };

  const filtered = reviews.filter((r) => {
    const isLive = r.published !== false && r.showOnHomepage && r.isApproved;
    if (filter === "live" && !isLive) return false;
    if (filter === "hidden" && isLive) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      (r.userName || r.displayName).toLowerCase().includes(q) ||
      r.userEmail.toLowerCase().includes(q) ||
      (r.userRole || r.roleTitle).toLowerCase().includes(q) ||
      r.comment.toLowerCase().includes(q) ||
      r.headline.toLowerCase().includes(q)
    );
  });

  const liveCount = reviews.filter(
    (r) => r.published !== false && r.showOnHomepage && r.isApproved
  ).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">Customer Reviews</h2>
          <p className="text-xs text-neutral-400 mt-0.5">
            {reviews.length} total reviews ·{" "}
            <span className="text-[#a3e635] font-mono">
              {liveCount} live on homepage
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadReviews()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] px-3 py-2 text-xs font-medium text-neutral-200 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by user, email, role, or review text..."
            className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] pl-9 pr-3 py-2 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none"
          />
        </div>
        <div className="inline-flex rounded-xl border border-white/[0.08] bg-[#0B0C0E] p-1 self-start">
          {(["all", "live", "hidden"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize transition-colors cursor-pointer ${
                filter === tab
                  ? "bg-[#a3e635] text-[#0B0C0E] font-semibold"
                  : "text-neutral-400 hover:text-white"
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-neutral-400 py-8">
          <Loader2 className="w-4 h-4 animate-spin text-[#a3e635]" />
          <span>Loading customer reviews...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#121417] p-8 text-center text-sm text-neutral-500">
          No customer reviews match the current filter.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((rev) => {
            const isLive =
              rev.published !== false && rev.showOnHomepage && rev.isApproved;
            const avg = ((rev.helpfulnessStars + rev.accuracyStars) / 2).toFixed(1);
            const isBusy = busyId === rev.id;
            return (
              <div
                key={rev.id}
                className="rounded-2xl border border-white/[0.08] bg-[#121417] p-4 sm:p-5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 font-mono text-xs font-semibold text-[#a3e635]">
                        <Star className="w-3.5 h-3.5 fill-[#a3e635]" />
                        {avg} · {rev.experienceRating} · {rev.responseSpeedValue}
                        {rev.responseSpeedUnit}
                      </span>
                      <span
                        className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded border ${
                          isLive
                            ? "border-[#a3e635]/40 bg-[#a3e635]/10 text-[#a3e635]"
                            : "border-white/10 bg-white/[0.04] text-neutral-400"
                        }`}
                      >
                        {isLive ? "PUBLISHED" : "HIDDEN"}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-white">
                      {rev.userName || rev.displayName}{" "}
                      <span className="font-normal text-neutral-400">
                        · {rev.userRole || rev.roleTitle}
                      </span>
                    </div>
                    <div className="text-xs font-mono text-neutral-500">
                      {rev.userEmail || "No email"} · {formatDateTimeShort(rev.createdAt)}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleHomepage(rev)}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                        isLive
                          ? "border-amber-400/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20"
                          : "border-[#a3e635]/40 bg-[#a3e635]/15 text-[#a3e635] hover:bg-[#a3e635]/25"
                      }`}
                    >
                      {isLive ? (
                        <>
                          <EyeOff className="w-3.5 h-3.5" />
                          <span>Hide</span>
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          <span>Publish</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDeleteReview(rev)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 px-2.5 py-1.5 text-xs font-medium text-red-300 transition-colors cursor-pointer disabled:opacity-50"
                      title="Delete review"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                </div>

                {rev.headline && (
                  <p className="text-xs font-mono text-neutral-200">
                    Headline: &ldquo;{rev.headline}&rdquo;
                  </p>
                )}

                <p className="text-sm text-neutral-300 leading-relaxed bg-[#0B0C0E] rounded-xl border border-white/[0.06] p-3">
                  &ldquo;{rev.comment}&rdquo;
                </p>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// =========================================================================
// Super Admin: Demo Bookings Management
// =========================================================================

const DEMO_STATUSES: DemoBookingStatus[] = [
  "PENDING",
  "CONFIRMED",
  "COMPLETED",
  "CANCELLED",
];

export function AdminDemoBookingsSection() {
  const [bookings, setBookings] = useState<DemoBookingRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<"ALL" | DemoBookingStatus>(
    "ALL"
  );
  const [drafts, setDrafts] = useState<
    Record<string, { status: DemoBookingStatus; meetingLink: string }>
  >({});
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<string | null>(null);

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch(apiUrl("/api/admin/demo-bookings"), {
        credentials: "include",
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        bookings?: DemoBookingRecord[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || "Failed to load demo bookings.");
      } else {
        const list = Array.isArray(data.bookings) ? data.bookings : [];
        setBookings(list);
        const nextDrafts: Record<
          string,
          { status: DemoBookingStatus; meetingLink: string }
        > = {};
        for (const item of list) {
          nextDrafts[item.id] = {
            status: item.status,
            meetingLink: item.meetingLink || "",
          };
        }
        setDrafts(nextDrafts);
      }
    } catch {
      setErrorMsg("Network error loading demo bookings.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const handleSaveBooking = async (bookingId: string) => {
    const draft = drafts[bookingId];
    if (!draft) return;

    setSavingId(bookingId);
    setSavedId(null);
    setErrorMsg(null);
    try {
      const res = await fetch(
        apiUrl(`/api/admin/demo-bookings/${encodeURIComponent(bookingId)}`),
        {
          method: "PATCH",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            ...ADMIN_CSRF_HEADER,
          },
          body: JSON.stringify({
            status: draft.status,
            meetingLink: draft.meetingLink.trim(),
          }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        booking?: DemoBookingRecord;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.booking) {
        setErrorMsg(data.error || "Failed to update demo booking.");
      } else {
        setBookings((prev) =>
          prev.map((b) => (b.id === bookingId ? data.booking! : b))
        );
        setSavedId(bookingId);
        setTimeout(() => {
          setSavedId((curr) => (curr === bookingId ? null : curr));
        }, 2500);
      }
    } catch {
      setErrorMsg("Network error updating demo booking.");
    } finally {
      setSavingId(null);
    }
  };

  const filtered = bookings.filter((b) =>
    statusFilter === "ALL" ? true : b.status === statusFilter
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">Demo Bookings</h2>
          <p className="text-xs text-neutral-400 mt-0.5">
            {bookings.length} total demo requests · Confirm slots and attach Google Meet links.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadBookings()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] hover:bg-white/[0.08] px-3 py-2 text-xs font-medium text-neutral-200 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh</span>
        </button>
      </div>

      {/* Status filter */}
      <div className="inline-flex flex-wrap gap-1 rounded-xl border border-white/[0.08] bg-[#0B0C0E] p-1">
        {(["ALL", ...DEMO_STATUSES] as const).map((st) => (
          <button
            key={st}
            type="button"
            onClick={() => setStatusFilter(st)}
            className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
              statusFilter === st
                ? "bg-[#a3e635] text-[#0B0C0E] font-semibold"
                : "text-neutral-400 hover:text-white"
            }`}
          >
            {st}
          </button>
        ))}
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-neutral-400 py-8">
          <Loader2 className="w-4 h-4 animate-spin text-[#a3e635]" />
          <span>Loading demo bookings...</span>
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#121417] p-8 text-center text-sm text-neutral-500">
          No demo bookings found for this status.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((b) => {
            const draft = drafts[b.id] || {
              status: b.status,
              meetingLink: b.meetingLink || "",
            };
            const isSaving = savingId === b.id;
            const justSaved = savedId === b.id;
            return (
              <div
                key={b.id}
                className="rounded-2xl border border-white/[0.08] bg-[#121417] p-4 sm:p-5 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-white">
                      {b.userName}{" "}
                      <span className="font-mono text-xs font-normal text-neutral-400">
                        ({b.userEmail})
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-[#a3e635]">
                      <span className="inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5" />
                        {formatDmyDate(b.preferredDate)}
                      </span>
                      <span className="text-neutral-300">{b.timeSlot}</span>
                      <span className="text-neutral-400">
                        {b.connectThrough} · {b.preferredLanguage}
                        {b.phone ? ` · ${b.phone}` : ""}
                      </span>
                    </div>
                  </div>
                  <span className="text-[11px] font-mono text-neutral-500">
                    Requested {formatDateTimeShort(b.createdAt)}
                  </span>
                </div>

                <p className="text-sm text-neutral-300 bg-[#0B0C0E] rounded-xl border border-white/[0.06] p-3">
                  {b.notes}
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-[160px_1fr_auto] gap-2.5 items-center pt-1">
                  <select
                    value={draft.status}
                    onChange={(e) =>
                      setDrafts((prev) => ({
                        ...prev,
                        [b.id]: {
                          ...draft,
                          status: e.target.value as DemoBookingStatus,
                        },
                      }))
                    }
                    className="rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3 py-2 text-xs font-mono text-white focus:border-[#a3e635] focus:outline-none cursor-pointer"
                  >
                    {DEMO_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>

                  <div className="relative">
                    <input
                      type="url"
                      value={draft.meetingLink}
                      onChange={(e) =>
                        setDrafts((prev) => ({
                          ...prev,
                          [b.id]: {
                            ...draft,
                            meetingLink: e.target.value,
                          },
                        }))
                      }
                      placeholder="https://meet.google.com/xxx-xxxx-xxx"
                      className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3 py-2 text-xs font-mono text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => void handleSaveBooking(b.id)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-50 text-[#0B0C0E] font-semibold text-xs px-4 py-2 transition-colors cursor-pointer"
                    >
                      {isSaving ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : justSaved ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : null}
                      <span>{justSaved ? "Saved" : "Save"}</span>
                    </button>

                    {b.meetingLink &&
                      /^https?:\/\//i.test(b.meetingLink.trim()) && (
                        <a
                          href={b.meetingLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-2 rounded-xl border border-white/[0.1] text-neutral-300 hover:text-[#a3e635] hover:border-[#a3e635]/40 transition-colors"
                          title="Open meeting link"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
