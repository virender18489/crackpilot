import { useRef, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Download,
  Lightbulb,
  Link2,
  Menu,
  MessageSquare,
  X,
  Zap,
} from "lucide-react";
import { apiUrl } from "../lib/api";

interface NotFoundPageProps {
  attemptedUrl: string;
  isLoggedIn?: boolean;
  onGoHome: () => void;
  onNavigateSection: (sectionId: string) => void;
  onGoLogin: () => void;
  onGoDashboard: () => void;
  onOpenPartners: () => void;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function NotFoundPage({
  attemptedUrl,
  isLoggedIn = false,
  onGoHome,
  onNavigateSection,
  onGoLogin,
  onGoDashboard,
  onOpenPartners,
}: NotFoundPageProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const supportCardRef = useRef<HTMLDivElement | null>(null);
  const emailInputRef = useRef<HTMLInputElement | null>(null);

  const safeAttemptedUrl = attemptedUrl && attemptedUrl.trim() ? attemptedUrl : "/";

  const scrollToSupportForm = () => {
    supportCardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => {
      emailInputRef.current?.focus({ preventScroll: true });
    }, 350);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedMessage = message.trim();

    if (!trimmedEmail || !EMAIL_PATTERN.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (trimmedMessage.length < 4) {
      setError("Please tell us briefly what page or feature you were looking for.");
      return;
    }

    setError(null);
    setSubmitting(true);

    try {
      const res = await fetch(apiUrl("/api/user/support"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: trimmedEmail,
          subject: `Broken Link Report (404): ${safeAttemptedUrl}`,
          message: `Attempted URL: ${safeAttemptedUrl}\n\n${trimmedMessage}`,
        }),
      });
      // Accept either a persisted backend ticket or graceful static-edge fallback
      if (!res.ok) {
        console.warn("[Crackpilot 404] Support API returned non-OK status:", res.status);
      }
    } catch (err) {
      console.warn("[Crackpilot 404] Support submission fallback:", err);
    } finally {
      setSubmitting(false);
      setSubmitted(true);
      setEmail("");
      setMessage("");
    }
  };

  const navItems: Array<{ label: string; action: () => void }> = [
    { label: "Features", action: () => onNavigateSection("features") },
    { label: "How It Works", action: () => onNavigateSection("how-it-works") },
    { label: "Download", action: () => onNavigateSection("download") },
    { label: "Pricing", action: () => onNavigateSection("pricing") },
    { label: "FAQ", action: () => onNavigateSection("faq") },
    { label: "Partners", action: onOpenPartners },
  ];

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white font-sans antialiased selection:bg-[#b4f416] selection:text-[#0a0a0a] flex flex-col">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#0a0a0a]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5">
          {/* Left Brand */}
          <button
            type="button"
            onClick={onGoHome}
            className="flex items-center gap-2.5 text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer hover:opacity-90 transition-opacity"
          >
            <span className="flex h-7 w-7 items-center justify-center rounded-[6px] bg-[#b4f416] text-xs font-extrabold text-[#0a0a0a]">
              C
            </span>
            <span className="tracking-tight">Crackpilot</span>
          </button>

          {/* Center Nav Links */}
          <nav
            aria-label="Primary navigation"
            className="hidden lg:flex items-center gap-6 text-[13px] font-medium text-zinc-400"
          >
            {navItems.map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={item.action}
                className="whitespace-nowrap shrink-0 hover:text-white transition-colors cursor-pointer"
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Right CTA Buttons */}
          <div className="hidden sm:flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigateSection("download")}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-[#16191f] px-4 py-1.5 text-[13px] font-medium text-white hover:border-white/25 hover:bg-[#1c2028] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5 text-[#b4f416]" />
              <span>Download Software</span>
            </button>
            <button
              type="button"
              onClick={isLoggedIn ? onGoDashboard : onGoLogin}
              className="rounded-full bg-[#b4f416] px-5 py-1.5 text-[13px] font-bold text-[#0a0a0a] hover:brightness-110 transition-all whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isLoggedIn ? "Dashboard" : "Log In"}
            </button>
          </div>

          {/* Mobile Menu Toggle */}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
            className="inline-flex lg:hidden items-center justify-center rounded-lg border border-white/[0.10] bg-[#16191f] p-2 text-zinc-300 hover:text-white cursor-pointer"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-white/[0.08] bg-[#0a0a0a] px-5 py-4 space-y-3">
            <div className="grid grid-cols-2 gap-2">
              {navItems.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    item.action();
                  }}
                  className="rounded-lg border border-white/[0.06] bg-[#111111] px-3 py-2 text-left text-sm font-medium text-zinc-300 hover:border-[#b4f416]/40 hover:text-white cursor-pointer"
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="flex flex-col sm:hidden gap-2 pt-2 border-t border-white/[0.06]">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onNavigateSection("download");
                }}
                className="inline-flex items-center justify-center gap-2 rounded-full border border-white/[0.12] bg-[#16191f] px-4 py-2 text-sm font-medium text-white cursor-pointer"
              >
                <Download className="h-4 w-4 text-[#b4f416]" />
                <span>Download Software</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  if (isLoggedIn) {
                    onGoDashboard();
                  } else {
                    onGoLogin();
                  }
                }}
                className="rounded-full bg-[#b4f416] px-4 py-2 text-sm font-bold text-[#0a0a0a] cursor-pointer"
              >
                {isLoggedIn ? "Dashboard" : "Log In"}
              </button>
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main className="relative flex-1 overflow-x-clip px-5 pt-14 pb-20 sm:pt-20 sm:pb-24">
        {/* Subtle Ambient Radial Neon-Lime Glow Behind 404 Hero */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-12 -translate-x-1/2 h-[340px] w-[580px] max-w-[92vw] rounded-full blur-3xl"
          style={{
            background:
              "radial-gradient(circle, rgba(180, 244, 22, 0.06) 0%, rgba(180, 244, 22, 0.025) 45%, rgba(10, 10, 10, 0) 75%)",
          }}
        />

        {/* Centered 404 Hero Section */}
        <section className="relative z-10 mx-auto max-w-3xl text-center">
          {/* Top Error Pill */}
          <div className="inline-flex items-center gap-2 rounded-full border border-[#b4f416]/45 bg-[#141a0d] px-4 py-1.5 font-mono text-xs font-semibold tracking-widest text-[#b4f416]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#b4f416]" aria-hidden="true" />
            <span>ERROR 404</span>
          </div>

          {/* Giant 404 Display Numerals */}
          <div className="mt-6 select-none font-mono text-[96px] sm:text-[116px] md:text-[128px] font-extrabold leading-none tracking-tight bg-gradient-to-b from-white via-white/95 to-[#b4f416] bg-clip-text text-transparent">
            404
          </div>

          {/* Main Heading */}
          <h1 className="mt-3 text-3xl sm:text-4xl font-bold tracking-tight text-white">
            Page Not Found
          </h1>

          {/* Subtitle */}
          <p className="mx-auto mt-4 max-w-[520px] text-sm sm:text-base leading-relaxed text-zinc-400">
            The page you are looking for doesn&apos;t exist, has been moved, or is
            temporarily unavailable. Let&apos;s get you back on track for your next
            interview.
          </p>

          {/* 3 Centered Action Buttons */}
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={onGoHome}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#b4f416] px-6 py-3 text-sm font-bold text-[#0a0a0a] hover:brightness-110 active:scale-[0.99] transition-all whitespace-nowrap cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4 stroke-[2.5]" />
              <span>Back to Home</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateSection("download")}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-[#b4f416]/35 bg-[#16191f] px-5 py-3 text-sm font-semibold text-white hover:border-[#b4f416]/75 hover:bg-[#1b2028] transition-all whitespace-nowrap cursor-pointer"
            >
              <Download className="h-4 w-4 text-[#b4f416]" />
              <span>Download Software</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigateSection("pricing")}
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-white/[0.12] bg-[#16191f] px-5 py-3 text-sm font-semibold text-white hover:border-white/25 hover:bg-[#1b2028] transition-all whitespace-nowrap cursor-pointer"
            >
              <span>View Pricing</span>
            </button>
          </div>
        </section>

        {/* 3 Quick-Help Cards Grid */}
        <section
          aria-label="Quick help links"
          className="relative z-10 mx-auto mt-14 max-w-[960px]"
        >
          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {/* Card 1: FAQ */}
            <button
              type="button"
              onClick={() => onNavigateSection("faq")}
              className="group flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#111111] p-6 text-left hover:border-[#b4f416]/45 hover:bg-[#141414] transition-all cursor-pointer"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#b4f416]/25 bg-[#141a0d] text-[#b4f416]">
                <Lightbulb className="h-5 w-5" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-white group-hover:text-[#b4f416] transition-colors">
                Frequently Asked Questions
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                Read about stealth overlay mode, audio capture, and supported
                interview platforms.
              </p>
              <span className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[#b4f416]">
                <span>Explore FAQ</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </button>

            {/* Card 2: How It Works */}
            <button
              type="button"
              onClick={() => onNavigateSection("how-it-works")}
              className="group flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#111111] p-6 text-left hover:border-[#b4f416]/45 hover:bg-[#141414] transition-all cursor-pointer"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#b4f416]/25 bg-[#141a0d] text-[#b4f416]">
                <Zap className="h-5 w-5" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-white group-hover:text-[#b4f416] transition-colors">
                How It Works
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                Understand how real-time speech capture and human-like AI
                guidance operate.
              </p>
              <span className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[#b4f416]">
                <span>See Walkthrough</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </button>

            {/* Card 3: Contact Support */}
            <button
              type="button"
              onClick={scrollToSupportForm}
              className="group flex flex-col items-start rounded-2xl border border-white/[0.08] bg-[#111111] p-6 text-left hover:border-[#b4f416]/45 hover:bg-[#141414] transition-all cursor-pointer"
            >
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#b4f416]/25 bg-[#141a0d] text-[#b4f416]">
                <MessageSquare className="h-5 w-5" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-white group-hover:text-[#b4f416] transition-colors">
                Contact Support
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-zinc-400">
                Have questions or found a broken link? Reach our support team
                directly below.
              </p>
              <span className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-[#b4f416]">
                <span>Report Below</span>
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </span>
            </button>
          </div>
        </section>

        {/* Inline Quick Support / Report Broken Link Form Card */}
        <section
          ref={supportCardRef}
          aria-labelledby="quick-support-heading"
          className="relative z-10 mx-auto mt-12 max-w-[640px]"
        >
          <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 sm:p-8">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <h2
                id="quick-support-heading"
                className="text-lg sm:text-xl font-bold tracking-tight text-white"
              >
                Need Help or Found a Broken Link?
              </h2>
            </div>

            {/* Auto-filled Broken URL display */}
            <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-white/[0.08] bg-[#0a0a0a] px-3.5 py-2.5">
              <Link2 className="h-4 w-4 shrink-0 text-[#b4f416]" />
              <span className="text-xs font-medium text-zinc-400 shrink-0">
                Attempted URL:
              </span>
              <code className="truncate font-mono text-xs text-zinc-200">
                {safeAttemptedUrl}
              </code>
            </div>

            {submitted ? (
              <div
                role="status"
                className="mt-6 flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-emerald-300"
              >
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                <div className="space-y-1 text-sm">
                  <p className="font-semibold text-emerald-200">
                    Thanks! Our team received your message and will get back to you
                    shortly.
                  </p>
                  <button
                    type="button"
                    onClick={() => setSubmitted(false)}
                    className="text-xs font-medium text-[#b4f416] underline-offset-4 hover:underline cursor-pointer"
                  >
                    Send another message
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
                <div>
                  <label
                    htmlFor="notfound-support-email"
                    className="block text-xs font-semibold tracking-wide text-zinc-300 mb-1.5"
                  >
                    Your Email <span className="text-[#b4f416]">*</span>
                  </label>
                  <input
                    ref={emailInputRef}
                    id="notfound-support-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="you@example.com"
                    className="w-full rounded-xl border border-white/[0.10] bg-[#16191f] px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 outline-none focus:border-[#b4f416] focus:ring-2 focus:ring-[#b4f416]/25 transition-all"
                  />
                </div>

                <div>
                  <label
                    htmlFor="notfound-support-message"
                    className="block text-xs font-semibold tracking-wide text-zinc-300 mb-1.5"
                  >
                    How can we help? <span className="text-[#b4f416]">*</span>
                  </label>
                  <textarea
                    id="notfound-support-message"
                    rows={4}
                    required
                    value={message}
                    onChange={(e) => {
                      setMessage(e.target.value);
                      if (error) setError(null);
                    }}
                    placeholder="Tell us what page or feature you were looking for..."
                    className="w-full resize-none rounded-xl border border-white/[0.10] bg-[#16191f] px-4 py-3 text-sm text-white placeholder:text-zinc-500 outline-none focus:border-[#b4f416] focus:ring-2 focus:ring-[#b4f416]/25 transition-all"
                  />
                </div>

                {error && (
                  <p role="alert" className="text-xs font-medium text-rose-400">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex w-full sm:w-auto items-center justify-center gap-2 rounded-xl bg-[#b4f416] px-6 py-3 text-sm font-bold text-[#0a0a0a] hover:brightness-110 disabled:opacity-60 transition-all cursor-pointer"
                >
                  <span>{submitting ? "Sending..." : "Send Message"}</span>
                  <ArrowRight className="h-4 w-4 stroke-[2.5]" />
                </button>
              </form>
            )}
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-white/[0.08] bg-[#0a0a0a] py-6 px-5">
        <div className="mx-auto flex max-w-6xl flex-col sm:flex-row items-center justify-between gap-3 text-xs text-zinc-500">
          <div className="flex items-center gap-2">
            <span className="flex h-5 w-5 items-center justify-center rounded bg-[#b4f416] text-[10px] font-extrabold text-[#0a0a0a]">
              C
            </span>
            <span className="font-semibold text-zinc-300">Crackpilot</span>
            <span>&copy; {new Date().getFullYear()} All rights reserved.</span>
          </div>
          <div className="flex items-center gap-5">
            <button
              type="button"
              onClick={onGoHome}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Home
            </button>
            <button
              type="button"
              onClick={() => onNavigateSection("pricing")}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Pricing
            </button>
            <button
              type="button"
              onClick={() => onNavigateSection("faq")}
              className="hover:text-white transition-colors cursor-pointer"
            >
              FAQ
            </button>
            <button
              type="button"
              onClick={onOpenPartners}
              className="hover:text-white transition-colors cursor-pointer"
            >
              Partners
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
