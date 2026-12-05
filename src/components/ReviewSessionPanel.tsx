import React, { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Globe,
  Loader2,
  Send,
  Sparkles,
  Star,
  Zap,
} from "lucide-react";
import { apiUrl } from "../lib/api";
import type {
  ExperienceRating,
  ResponseSpeedUnit,
  SessionReviewRecord,
  TargetProfile,
  UserAccount,
} from "../types";

interface ReviewSessionPanelProps {
  user: UserAccount | null;
  profile: TargetProfile;
}

const EXPERIENCE_OPTIONS: Array<{
  value: ExperienceRating;
  emoji: string;
  label: string;
  tag: string;
}> = [
  { value: "Excellent", emoji: "🚀", label: "Excellent", tag: "ACED IT!" },
  { value: "Good", emoji: "👍", label: "Good", tag: "WENT WELL" },
  { value: "Average", emoji: "😳", label: "Average", tag: "OKAY" },
  { value: "Poor", emoji: "👎", label: "Poor", tag: "NEEDS WORK" },
];

function formatReviewDate(iso: string): string {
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

export function ReviewSessionPanel({ user, profile }: ReviewSessionPanelProps) {
  const [experienceRating, setExperienceRating] =
    useState<ExperienceRating>("Excellent");
  const [helpfulnessStars, setHelpfulnessStars] = useState<number>(5);
  const [helpfulnessHover, setHelpfulnessHover] = useState<number>(0);
  const [accuracyStars, setAccuracyStars] = useState<number>(5);
  const [accuracyHover, setAccuracyHover] = useState<number>(0);
  const [responseSpeedValue, setResponseSpeedValue] = useState<string>("200");
  const [responseSpeedUnit, setResponseSpeedUnit] =
    useState<ResponseSpeedUnit>("ms");

  const [displayName, setDisplayName] = useState<string>(user?.name || "");
  const [roleTitle, setRoleTitle] = useState<string>(profile?.role || "");
  const [headline, setHeadline] = useState<string>("");
  const [comment, setComment] = useState<string>("");
  const [showOnHomepage, setShowOnHomepage] = useState<boolean>(true);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [pastReviews, setPastReviews] = useState<SessionReviewRecord[]>([]);
  const [loadingReviews, setLoadingReviews] = useState(true);

  useEffect(() => {
    if (!displayName && user?.name) {
      setDisplayName(user.name);
    }
  }, [user?.name, displayName]);

  useEffect(() => {
    if (!roleTitle && profile?.role) {
      setRoleTitle(profile.role);
    }
  }, [profile?.role, roleTitle]);

  const loadMyReviews = useCallback(async () => {
    setLoadingReviews(true);
    try {
      const res = await fetch(apiUrl("/api/reviews?mine=true"), {
        credentials: "include",
      });
      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          reviews?: SessionReviewRecord[];
        };
        if (Array.isArray(data.reviews)) {
          setPastReviews(data.reviews);
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingReviews(false);
    }
  }, []);

  useEffect(() => {
    void loadMyReviews();
  }, [loadMyReviews]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setToastMsg(null);

    const trimmedName = displayName.trim();
    const trimmedComment = comment.trim();
    const parsedSpeed = Number(responseSpeedValue);

    if (trimmedName.length < 2) {
      setErrorMsg("Please enter your Display Name (at least 2 characters).");
      return;
    }
    if (trimmedComment.length < 10) {
      setErrorMsg("Please share at least 10 characters in your review.");
      return;
    }
    if (!Number.isFinite(parsedSpeed) || parsedSpeed <= 0) {
      setErrorMsg("Please enter a valid positive response speed.");
      return;
    }

    setSubmitting(true);
    try {
      const resolvedRole = roleTitle.trim() || "Verified Candidate";
      const res = await fetch(apiUrl("/api/reviews"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          displayName: trimmedName,
          userName: trimmedName,
          roleTitle: resolvedRole,
          userRole: resolvedRole,
          headline: headline.trim(),
          experienceRating,
          helpfulnessStars,
          accuracyStars,
          responseSpeedValue: parsedSpeed,
          responseSpeedUnit,
          comment: trimmedComment,
          published: showOnHomepage,
          showOnHomepage,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        review?: SessionReviewRecord;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || "Failed to submit review. Please try again.");
        return;
      }

      try {
        window.sessionStorage.setItem(
          "crackpilot_review_updated_at",
          String(Date.now())
        );
      } catch {
        // Ignore storage errors
      }

      if (data.review) {
        setPastReviews((prev) => [data.review!, ...prev]);
        if (data.review.published !== false && data.review.showOnHomepage) {
          setToastMsg("Your review is now live on the homepage!");
        } else {
          setToastMsg("Thank you! Your session review has been submitted.");
        }
      } else {
        setToastMsg("Thank you! Your session review has been submitted.");
      }

      setHeadline("");
      setComment("");
    } catch {
      setErrorMsg("Network error while submitting your review.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8 pb-12">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 border-b border-white/[0.08] pb-5">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
            Review Session
          </h1>
          <p className="mt-1.5 text-sm text-neutral-400">
            Help us train the AI by sharing your recent session experience.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 text-xs font-mono text-[#a3e635] bg-[#a3e635]/10 border border-[#a3e635]/25 px-3 py-1.5 rounded-lg self-start sm:self-auto">
          <Sparkles className="w-3.5 h-3.5" />
          <span>VERIFIED CANDIDATE FEEDBACK</span>
        </div>
      </div>

      {/* Confirmation Toast */}
      {toastMsg && (
        <div className="flex items-center gap-3 rounded-xl border border-[#a3e635]/40 bg-[#a3e635]/10 px-4 py-3.5 text-sm text-[#d9f99d]">
          <CheckCircle2 className="w-5 h-5 text-[#a3e635] shrink-0" />
          <span className="font-medium">{toastMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* 1. Experience Selector */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 sm:p-6">
          <label className="block text-sm font-semibold text-white mb-1">
            How did the session go?
          </label>
          <p className="text-xs text-neutral-400 mb-4">
            Select the outcome that best describes your latest interview or practice run.
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {EXPERIENCE_OPTIONS.map((opt) => {
              const active = experienceRating === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setExperienceRating(opt.value)}
                  className={`group flex flex-col items-center justify-center rounded-xl border px-3 py-4 text-center transition-all cursor-pointer ${
                    active
                      ? "border-[#a3e635] bg-[#a3e635]/10 shadow-[0_0_24px_rgba(163,230,53,0.12)]"
                      : "border-white/[0.08] bg-[#0B0C0E] hover:border-white/20 hover:bg-white/[0.03]"
                  }`}
                >
                  <span className="text-2xl mb-2" aria-hidden="true">
                    {opt.emoji}
                  </span>
                  <span
                    className={`text-sm font-semibold ${
                      active ? "text-white" : "text-neutral-200"
                    }`}
                  >
                    {opt.label}
                  </span>
                  <span
                    className={`mt-1 text-[10px] font-mono tracking-wider uppercase ${
                      active ? "text-[#a3e635]" : "text-neutral-500"
                    }`}
                  >
                    {opt.tag}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* 2. Star Ratings & Response Speed */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* AI Helpfulness */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-sm font-semibold text-white">
                AI Helpfulness
              </span>
              <span className="font-mono text-xs font-bold text-[#0B0C0E] bg-[#a3e635] px-2 py-0.5 rounded-md tabular-nums">
                {helpfulnessStars.toFixed(1)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((n) => {
                const filled = n <= (helpfulnessHover || helpfulnessStars);
                return (
                  <button
                    key={n}
                    type="button"
                    aria-label={`Rate AI Helpfulness ${n} out of 5`}
                    onMouseEnter={() => setHelpfulnessHover(n)}
                    onMouseLeave={() => setHelpfulnessHover(0)}
                    onClick={() => setHelpfulnessStars(n)}
                    className="p-1 transition-transform hover:scale-110 cursor-pointer"
                  >
                    <Star
                      className={`w-6 h-6 transition-colors ${
                        filled
                          ? "fill-[#a3e635] text-[#a3e635]"
                          : "text-neutral-600"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-[11px] text-neutral-500">
              How useful were the cues during live questions?
            </p>
          </div>

          {/* AI Accuracy */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-sm font-semibold text-white">
                AI Accuracy
              </span>
              <span className="font-mono text-xs font-bold text-[#0B0C0E] bg-[#a3e635] px-2 py-0.5 rounded-md tabular-nums">
                {accuracyStars.toFixed(1)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {[1, 2, 3, 4, 5].map((n) => {
                const filled = n <= (accuracyHover || accuracyStars);
                return (
                  <button
                    key={n}
                    type="button"
                    aria-label={`Rate AI Accuracy ${n} out of 5`}
                    onMouseEnter={() => setAccuracyHover(n)}
                    onMouseLeave={() => setAccuracyHover(0)}
                    onClick={() => setAccuracyStars(n)}
                    className="p-1 transition-transform hover:scale-110 cursor-pointer"
                  >
                    <Star
                      className={`w-6 h-6 transition-colors ${
                        filled
                          ? "fill-[#a3e635] text-[#a3e635]"
                          : "text-neutral-600"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-[11px] text-neutral-500">
              How accurate were technical & domain answers?
            </p>
          </div>

          {/* Average Response Speed */}
          <div className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-sm font-semibold text-white">
                Average Response Speed
              </span>
              <Zap className="w-4 h-4 text-[#a3e635]" />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={1}
                max={10000}
                step="any"
                value={responseSpeedValue}
                onChange={(e) => setResponseSpeedValue(e.target.value)}
                className="w-full rounded-lg border border-white/[0.1] bg-[#0B0C0E] px-3 py-2 text-sm font-mono text-white focus:border-[#a3e635] focus:outline-none tabular-nums"
                placeholder="200"
              />
              <select
                value={responseSpeedUnit}
                onChange={(e) =>
                  setResponseSpeedUnit(
                    e.target.value === "s" ? "s" : "ms"
                  )
                }
                aria-label="Response speed unit"
                className="rounded-lg border border-white/[0.1] bg-[#0B0C0E] px-3 py-2 text-sm font-mono text-[#a3e635] focus:border-[#a3e635] focus:outline-none cursor-pointer"
              >
                <option value="ms">ms</option>
                <option value="s">s</option>
              </select>
            </div>
            <p className="mt-3 text-[11px] text-neutral-500">
              Measured time-to-first-word during your session.
            </p>
          </div>
        </section>

        {/* 3. Public Review Card Details */}
        <section className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 sm:p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-white">
              Public Review Card Details
            </h2>
            <p className="text-xs text-neutral-400 mt-0.5">
              Your private email is never displayed publicly on the homepage.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="review-display-name"
                className="block text-xs font-medium text-neutral-300 mb-1.5"
              >
                Display Name <span className="text-[#a3e635]">*</span>
              </label>
              <input
                id="review-display-name"
                type="text"
                required
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Rohan K."
                className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="review-role-title"
                className="block text-xs font-medium text-neutral-300 mb-1.5"
              >
                Your Role / Title
              </label>
              <input
                id="review-role-title"
                type="text"
                maxLength={100}
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                placeholder="e.g. Senior React Developer, Product Manager"
                className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="review-headline"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              Review Headline <span className="text-neutral-500">(optional)</span>
            </label>
            <input
              id="review-headline"
              type="text"
              maxLength={120}
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              placeholder='e.g. "Cracked technical panel in 200ms"'
              className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="review-comment"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              Your Review Feedback <span className="text-[#a3e635]">*</span>
            </label>
            <textarea
              id="review-comment"
              required
              rows={4}
              maxLength={1200}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Share how CrackPilot helped during your technical, behavioral, or domain interview..."
              className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none resize-y"
            />
            <div className="mt-1 flex justify-between text-[11px] text-neutral-500">
              <span>Minimum 10 characters</span>
              <span className="font-mono tabular-nums">
                {comment.length} / 1200
              </span>
            </div>
          </div>

          <label className="flex items-start gap-3 rounded-xl border border-white/[0.08] bg-[#0B0C0E] p-3.5 cursor-pointer hover:border-white/15 transition-colors">
            <input
              type="checkbox"
              checked={showOnHomepage}
              onChange={(e) => setShowOnHomepage(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-white/20 accent-[#a3e635] cursor-pointer"
            />
            <div className="text-sm">
              <span className="font-medium text-white">
                Publish my review on the CrackPilot homepage
              </span>
              <p className="text-xs text-neutral-400 mt-0.5">
                Published reviews appear immediately in our live homepage customer reviews carousel.
              </p>
            </div>
          </label>

          <div className="pt-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <p className="text-xs text-neutral-500">
              Preview badge:{" "}
              <span className="font-mono text-[#a3e635]">
                ★ {((helpfulnessStars + accuracyStars) / 2).toFixed(1)} ·{" "}
                {experienceRating} · {responseSpeedValue || "200"}
                {responseSpeedUnit} Response
              </span>
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-60 text-[#0B0C0E] font-semibold text-sm px-6 py-3 transition-colors cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Submitting...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>Submit Review</span>
                </>
              )}
            </button>
          </div>
        </section>
      </form>

      {/* Past Submitted Reviews */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 sm:p-6">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h2 className="text-base font-semibold text-white">
            Your Past Submitted Reviews
          </h2>
          <span className="text-xs font-mono text-neutral-400 tabular-nums">
            {pastReviews.length} {pastReviews.length === 1 ? "review" : "reviews"}
          </span>
        </div>

        {loadingReviews ? (
          <div className="flex items-center gap-2 text-sm text-neutral-400 py-6">
            <Loader2 className="w-4 h-4 animate-spin text-[#a3e635]" />
            <span>Loading your reviews...</span>
          </div>
        ) : pastReviews.length === 0 ? (
          <p className="text-sm text-neutral-500 py-4">
            You haven&apos;t submitted a session review yet. Share your first experience above.
          </p>
        ) : (
          <div className="space-y-3">
            {pastReviews.map((rev) => {
              const avg = (
                (rev.helpfulnessStars + rev.accuracyStars) /
                2
              ).toFixed(1);
              const isLive =
                rev.published !== false && rev.showOnHomepage && rev.isApproved;
              return (
                <div
                  key={rev.id}
                  className="rounded-xl border border-white/[0.08] bg-[#0B0C0E] p-4 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[#a3e635]">
                        {avg} ★ · {rev.experienceRating} ·{" "}
                        {rev.responseSpeedValue}
                        {rev.responseSpeedUnit} response
                      </span>
                      {rev.headline && (
                        <span className="text-xs font-medium text-neutral-200">
                          — {rev.headline}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      {isLive ? (
                        <span className="inline-flex items-center gap-1 text-[#a3e635] bg-[#a3e635]/10 border border-[#a3e635]/25 px-2 py-0.5 rounded-md font-mono">
                          <Globe className="w-3 h-3" />
                          PUBLISHED
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-neutral-400 bg-white/[0.04] border border-white/[0.08] px-2 py-0.5 rounded-md font-mono">
                          <Clock className="w-3 h-3" />
                          HIDDEN
                        </span>
                      )}
                      <span className="text-neutral-500 font-mono">
                        {formatReviewDate(rev.createdAt)}
                      </span>
                    </div>
                  </div>
                  <p className="text-sm text-neutral-300 leading-relaxed">
                    &ldquo;{rev.comment}&rdquo;
                  </p>
                  <p className="text-xs text-neutral-500">
                    {rev.userName || rev.displayName} ·{" "}
                    {rev.userRole || rev.roleTitle}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
