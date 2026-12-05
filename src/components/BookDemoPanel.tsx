import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  MessageCircle,
  ShieldCheck,
  Video,
} from "lucide-react";
import { apiUrl } from "../lib/api";
import type {
  DemoBookingRecord,
  DemoBookingStatus,
  DemoConnectChannel,
  DemoPreferredLanguage,
  UserAccount,
} from "../types";

interface BookDemoPanelProps {
  user: UserAccount | null;
}

const DEMO_TIME_SLOTS = [
  "09:00 AM - 12:00 PM IST",
  "12:00 PM - 03:00 PM IST",
  "03:00 PM - 06:00 PM IST",
  "06:00 PM - 09:00 PM IST",
] as const;

function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function formatDmyDate(iso: string): string {
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return iso;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

function isSafeExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function getStatusBadgeClass(status: DemoBookingStatus): string {
  switch (status) {
    case "CONFIRMED":
      return "border-[#a3e635]/40 bg-[#a3e635]/15 text-[#a3e635]";
    case "COMPLETED":
      return "border-sky-400/35 bg-sky-500/15 text-sky-300";
    case "CANCELLED":
      return "border-red-500/35 bg-red-500/15 text-red-300";
    default:
      return "border-amber-400/35 bg-amber-500/15 text-amber-300";
  }
}

export function BookDemoPanel({ user }: BookDemoPanelProps) {
  const todayIso = useMemo(() => getTodayIsoDate(), []);

  const [preferredDate, setPreferredDate] = useState<string>("");
  const [timeSlot, setTimeSlot] = useState<string>("");
  const [connectThrough, setConnectThrough] =
    useState<DemoConnectChannel>("Google Meet");
  const [phone, setPhone] = useState<string>("");
  const [preferredLanguage, setPreferredLanguage] =
    useState<DemoPreferredLanguage>("English");
  const [notes, setNotes] = useState<string>("");
  const [robotVerified, setRobotVerified] = useState<boolean>(false);

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [bookings, setBookings] = useState<DemoBookingRecord[]>([]);
  const [loadingBookings, setLoadingBookings] = useState(true);

  const loadBookings = useCallback(async () => {
    setLoadingBookings(true);
    try {
      const res = await fetch(apiUrl("/api/demo-bookings"), {
        credentials: "include",
      });
      if (res.ok) {
        const data = (await res.json()) as {
          ok?: boolean;
          bookings?: DemoBookingRecord[];
        };
        if (Array.isArray(data.bookings)) {
          setBookings(data.bookings);
        }
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingBookings(false);
    }
  }, []);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!preferredDate) {
      setErrorMsg("Please select your Preferred Date.");
      return;
    }
    if (preferredDate < todayIso) {
      setErrorMsg("Preferred Date cannot be in the past.");
      return;
    }
    if (!timeSlot) {
      setErrorMsg("Please select a 3-hour Preferred Time Slot.");
      return;
    }
    if (notes.trim().length < 5) {
      setErrorMsg("Please tell us what you would like to see during the demo.");
      return;
    }
    if (!robotVerified) {
      setErrorMsg("Please check the 'I'm not a robot' verification box.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(apiUrl("/api/demo-bookings"), {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preferredDate,
          timeSlot,
          connectThrough,
          phone: connectThrough === "WhatsApp" ? phone.trim() : "",
          preferredLanguage,
          notes: notes.trim(),
          robotVerified: true,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        booking?: DemoBookingRecord;
      };
      if (!res.ok || !data.ok) {
        setErrorMsg(
          data.error || "Unable to schedule your demo right now. Please try again."
        );
        return;
      }

      if (data.booking) {
        setBookings((prev) => [data.booking!, ...prev]);
      }
      setSuccessMsg(
        `Demo request scheduled for ${formatDmyDate(preferredDate)} (${timeSlot}). We will send your invite shortly.`
      );
      setPreferredDate("");
      setTimeSlot("");
      setPhone("");
      setNotes("");
      setRobotVerified(false);
    } catch {
      setErrorMsg("Network error while scheduling your demo.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8 pb-12">
      {/* Header */}
      <div className="border-b border-white/[0.08] pb-5">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
          Book a Demo
        </h1>
        <p className="mt-1.5 text-sm text-neutral-400">
          Schedule a live demonstration of our platform. We will send you an invite to connect.
        </p>
      </div>

      {successMsg && (
        <div className="flex items-center gap-3 rounded-xl border border-[#a3e635]/40 bg-[#a3e635]/10 px-4 py-3.5 text-sm text-[#d9f99d]">
          <CheckCircle2 className="w-5 h-5 text-[#a3e635] shrink-0" />
          <span className="font-medium">{successMsg}</span>
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-950/30 px-4 py-3 text-sm text-red-200">
          {errorMsg}
        </div>
      )}

      {/* Booking Form */}
      <form
        onSubmit={handleSubmit}
        className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 sm:p-6 space-y-5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Preferred Date */}
          <div>
            <label
              htmlFor="demo-preferred-date"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              Preferred Date <span className="text-[#a3e635]">*</span>
            </label>
            <div className="relative">
              <input
                id="demo-preferred-date"
                type="date"
                required
                min={todayIso}
                value={preferredDate}
                onChange={(e) => setPreferredDate(e.target.value)}
                className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white focus:border-[#a3e635] focus:outline-none [color-scheme:dark]"
              />
            </div>
            <p className="mt-1 text-[11px] font-mono text-neutral-500">
              {preferredDate
                ? `Selected: ${formatDmyDate(preferredDate)}`
                : "Format: dd-mm-yyyy (today or future dates)"}
            </p>
          </div>

          {/* Preferred Time Slot */}
          <div>
            <label
              htmlFor="demo-time-slot"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              Preferred Time Slot <span className="text-[#a3e635]">*</span>
            </label>
            <select
              id="demo-time-slot"
              required
              value={timeSlot}
              onChange={(e) => setTimeSlot(e.target.value)}
              className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white focus:border-[#a3e635] focus:outline-none cursor-pointer"
            >
              <option value="" disabled>
                Select a 3-hour slot
              </option>
              {DEMO_TIME_SLOTS.map((slot) => (
                <option key={slot} value={slot}>
                  {slot}
                </option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-neutral-500">
              All slots are in Indian Standard Time (IST).
            </p>
          </div>
        </div>

        {/* Connect Through & Preferred Language */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {/* Connect Through */}
          <div>
            <span className="block text-xs font-medium text-neutral-300 mb-2">
              Connect Through
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              {(["Google Meet", "WhatsApp"] as DemoConnectChannel[]).map(
                (channel) => {
                  const active = connectThrough === channel;
                  return (
                    <label
                      key={channel}
                      className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm cursor-pointer transition-colors ${
                        active
                          ? "border-[#a3e635] bg-[#a3e635]/10 text-white"
                          : "border-white/[0.08] bg-[#0B0C0E] text-neutral-300 hover:border-white/20"
                      }`}
                    >
                      <input
                        type="radio"
                        name="connectThrough"
                        value={channel}
                        checked={active}
                        onChange={() => setConnectThrough(channel)}
                        className="accent-[#a3e635]"
                      />
                      {channel === "Google Meet" ? (
                        <Video className="w-4 h-4 text-[#a3e635] shrink-0" />
                      ) : (
                        <MessageCircle className="w-4 h-4 text-[#a3e635] shrink-0" />
                      )}
                      <span className="font-medium">{channel}</span>
                    </label>
                  );
                }
              )}
            </div>
          </div>

          {/* Preferred Language */}
          <div>
            <span className="block text-xs font-medium text-neutral-300 mb-2">
              Preferred Language
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { value: "English", label: "English" },
                  { value: "Hindi", label: "Hindi (हिंदी)" },
                ] as const
              ).map((lang) => {
                const active = preferredLanguage === lang.value;
                return (
                  <label
                    key={lang.value}
                    className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm cursor-pointer transition-colors ${
                      active
                        ? "border-[#a3e635] bg-[#a3e635]/10 text-white"
                        : "border-white/[0.08] bg-[#0B0C0E] text-neutral-300 hover:border-white/20"
                    }`}
                  >
                    <input
                      type="radio"
                      name="preferredLanguage"
                      value={lang.value}
                      checked={active}
                      onChange={() => setPreferredLanguage(lang.value)}
                      className="accent-[#a3e635]"
                    />
                    <Globe className="w-4 h-4 text-[#a3e635] shrink-0" />
                    <span className="font-medium">{lang.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* Optional WhatsApp Phone Number */}
        {connectThrough === "WhatsApp" && (
          <div>
            <label
              htmlFor="demo-whatsapp-phone"
              className="block text-xs font-medium text-neutral-300 mb-1.5"
            >
              WhatsApp Number <span className="text-neutral-500">(recommended)</span>
            </label>
            <input
              id="demo-whatsapp-phone"
              type="tel"
              maxLength={32}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none"
            />
          </div>
        )}

        {/* Notes */}
        <div>
          <label
            htmlFor="demo-notes"
            className="block text-xs font-medium text-neutral-300 mb-1.5"
          >
            What would you like to see? <span className="text-[#a3e635]">*</span>
          </label>
          <textarea
            id="demo-notes"
            required
            rows={4}
            maxLength={1200}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Tell us about your upcoming interview, coding rounds, stealth desktop setup, or any specific features you'd like demonstrated..."
            className="w-full rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-3.5 py-2.5 text-sm text-white placeholder:text-neutral-500 focus:border-[#a3e635] focus:outline-none resize-y"
          />
        </div>

        {/* Robot Verification Box */}
        <div className="flex items-center justify-between gap-4 rounded-xl border border-white/[0.1] bg-[#0B0C0E] px-4 py-3.5">
          <label className="flex items-center gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={robotVerified}
              onChange={(e) => setRobotVerified(e.target.checked)}
              className="h-5 w-5 rounded border-white/20 accent-[#a3e635] cursor-pointer"
            />
            <span className="text-sm font-medium text-white">
              I&apos;m not a robot
            </span>
          </label>
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-neutral-500">
            <ShieldCheck className="w-4 h-4 text-[#a3e635]" />
            <span>Human Verification</span>
          </div>
        </div>

        {/* Submit */}
        <button
          type="submit"
          disabled={submitting}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#a3e635] hover:bg-[#bef264] disabled:opacity-60 text-[#0B0C0E] font-semibold text-sm px-6 py-3.5 transition-colors cursor-pointer"
        >
          {submitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Scheduling Demo...</span>
            </>
          ) : (
            <>
              <Calendar className="w-4 h-4" />
              <span>Book Demo</span>
            </>
          )}
        </button>

        {user?.email && (
          <p className="text-center text-xs text-neutral-500">
            Invite details will be linked to{" "}
            <span className="text-neutral-300 font-mono">{user.email}</span>
          </p>
        )}
      </form>

      {/* Scheduled Demos List */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#121417] p-5 sm:p-6">
        <div className="flex items-center justify-between gap-2 mb-4">
          <h2 className="text-base font-semibold text-white">
            Your Scheduled Demos
          </h2>
          <span className="text-xs font-mono text-neutral-400 tabular-nums">
            {bookings.length} {bookings.length === 1 ? "booking" : "bookings"}
          </span>
        </div>

        {loadingBookings ? (
          <div className="flex items-center gap-2 text-sm text-neutral-400 py-6">
            <Loader2 className="w-4 h-4 animate-spin text-[#a3e635]" />
            <span>Loading your scheduled demos...</span>
          </div>
        ) : bookings.length === 0 ? (
          <p className="text-sm text-neutral-500 py-4">
            No demos scheduled yet. Pick a preferred date and time slot above.
          </p>
        ) : (
          <div className="space-y-3">
            {bookings.map((b) => {
              const hasValidLink = isSafeExternalUrl(b.meetingLink);
              return (
                <div
                  key={b.id}
                  className="rounded-xl border border-white/[0.08] bg-[#0B0C0E] p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5 text-sm font-medium text-white">
                      <span className="inline-flex items-center gap-1.5 font-mono text-[#a3e635]">
                        <Calendar className="w-3.5 h-3.5" />
                        {formatDmyDate(b.preferredDate)}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-neutral-300 text-xs font-mono">
                        <Clock className="w-3.5 h-3.5 text-neutral-500" />
                        {b.timeSlot}
                      </span>
                    </div>
                    <span
                      className={`text-[11px] font-mono font-semibold px-2.5 py-0.5 rounded-md border ${getStatusBadgeClass(
                        b.status
                      )}`}
                    >
                      {b.status}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-neutral-400">
                    <span>Channel: {b.connectThrough}</span>
                    <span>Language: {b.preferredLanguage}</span>
                    {b.phone && <span>Phone: {b.phone}</span>}
                  </div>

                  <p className="text-sm text-neutral-300 leading-relaxed">
                    {b.notes}
                  </p>

                  {hasValidLink && (
                    <div className="pt-1">
                      <a
                        href={b.meetingLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#a3e635]/15 border border-[#a3e635]/35 hover:bg-[#a3e635]/25 px-3 py-1.5 text-xs font-semibold text-[#a3e635] transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Join Live Demo Meeting</span>
                      </a>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
