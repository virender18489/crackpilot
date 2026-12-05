import { useEffect, useState } from "react";
import { AdminPanel } from "./components/AdminPanel";
import { Dashboard } from "./components/Dashboard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LandingPage } from "./components/LandingPage";
import { LoginView } from "./components/LoginView";
import { NotFoundPage } from "./components/NotFoundPage";
import { ResetPasswordView } from "./components/ResetPasswordView";
import {
  ReferralPortal,
  type PortalSubView,
} from "./components/ReferralPortal";
import { SoftwareOverlay } from "./components/SoftwareOverlay";
import { AGENT_SIDEBAR_TABS } from "./constants/agentTiers";
import { apiUrl, isDesktopApp } from "./lib/api";
import {
  clearOverlayAuthStorage,
  fetchLatestSoftwareRelease,
  fetchUserCredits,
  getPendingCheckoutPlan,
  hydrateWorkspaceState,
  isSessionTokenValid48h,
  logoutAccount,
  probeApiAvailable,
  probeBackendHealth,
  savePendingCheckoutPlan,
  subscribeLocalSync,
} from "./lib/clientStore";
import type {
  AccountQuotaSnapshot,
  AppReleaseInfo,
  CheckoutPlanPayload,
  DashboardTab,
  RootView,
  SessionTokenState,
  TargetProfile,
  UserAccount,
  UserCreditSnapshot,
} from "./types";

import {
  DEFAULT_ANSWER_STYLE,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "./data/roleSkills";

const DEFAULT_PROFILE: TargetProfile = {
  role: "Frontend Development (React, Next.js, Vue, Web)",
  experience: "Junior (1-3 Years)",
  skills: "",
  resumeFileName: "",
  resumeText: "",
  jdFileName: "",
  jdText: "",
  answerLanguage: "English",
  answerStyle: DEFAULT_ANSWER_STYLE,
  dsaModeEnabled: false,
  preferredLanguage: "Python",
};

function sanitizeProfile(raw: TargetProfile | null | undefined): TargetProfile {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PROFILE };
  }
  return {
    ...DEFAULT_PROFILE,
    ...raw,
    answerStyle: normalizeAnswerStyle(raw.answerStyle),
    dsaModeEnabled: Boolean(raw.dsaModeEnabled),
    preferredLanguage: normalizeProgrammingLanguage(raw.preferredLanguage),
  };
}

function isPortalPath(pathname: string): boolean {
  return (
    pathname === "/portal" ||
    pathname === "/portal/login" ||
    pathname === "/agent/dashboard" ||
    pathname === "/agent/add-referral" ||
    pathname === "/agent/wallet" ||
    pathname === "/agent/password" ||
    pathname === "/employee" ||
    pathname === "/employee/dashboard" ||
    pathname === "/employee/add-user" ||
    pathname === "/employee/wallet" ||
    pathname === "/employee/password" ||
    pathname === "/admin/dashboard"
  );
}

function getPortalSubViewFromLocation(): PortalSubView {
  if (typeof window === "undefined") return "login";
  const pathname = (window.location?.pathname || "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (pathname === "/admin/dashboard") return "admin_dashboard";
  if (pathname === "/agent/add-referral" || pathname === "/employee/add-user") {
    return "employee_add_user";
  }
  if (pathname === "/agent/wallet" || pathname === "/employee/wallet") {
    return "employee_wallet";
  }
  if (pathname === "/agent/password" || pathname === "/employee/password") {
    return "employee_password";
  }
  if (
    pathname === "/agent/dashboard" ||
    pathname === "/employee" ||
    pathname === "/employee/dashboard"
  ) {
    return "employee_dashboard";
  }
  return "login";
}

function getCurrentAttemptedUrl(): string {
  if (typeof window === "undefined") return "/";
  const path = window.location?.pathname || "/";
  const search = window.location?.search || "";
  return `${path}${search}`;
}

function getViewFromLocation(): RootView {
  if (typeof window === "undefined") return "landing";
  try {
    const pathname = (window.location?.pathname || "/")
      .replace(/\/+$/, "")
      .toLowerCase();
    const params = new URLSearchParams(window.location?.search || "");
    const mode = params.get("mode");

    if (isPortalPath(pathname) || mode === "portal") return "portal";
    if (pathname === "/admin" || mode === "admin") return "admin";
    if (pathname === "/reset-password" && params.get("role") === "admin") {
      return "admin";
    }
    if (
      pathname === "/overlay" ||
      pathname === "/software" ||
      mode === "software"
    )
      return "software";
    if (
      pathname === "/dashboard" ||
      pathname === "/agent" ||
      pathname === "/dashboard/agent" ||
      pathname === "/dashboard/knowledge" ||
      pathname === "/dashboard/profile" ||
      pathname === "/dashboard/sessions" ||
      pathname === "/dashboard/history" ||
      pathname === "/dashboard/billing" ||
      pathname === "/dashboard/password" ||
      pathname === "/dashboard/update-password" ||
      pathname === "/dashboard/settings" ||
      pathname === "/dashboard/support" ||
      pathname === "/dashboard/demo" ||
      pathname === "/dashboard/review" ||
      mode === "dashboard"
    )
      return "dashboard";
    if (pathname === "/login" || mode === "login") return "login";
    if (pathname === "/reset-password" || mode === "reset-password") return "reset_password";
    if (isDesktopApp()) return "software";
    if (pathname === "" || pathname === "/" || pathname === "/index.html") {
      return "landing";
    }
    return "not_found";
  } catch {
    return isDesktopApp() ? "software" : "landing";
  }
}

function getInitialDashboardTab(): DashboardTab {
  if (typeof window === "undefined") return "overview";
  const pathname = (window.location?.pathname || "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (pathname === "/agent" || pathname === "/dashboard/agent") return "agent";
  if (pathname === "/dashboard/knowledge") return "knowledge";
  if (pathname === "/dashboard/profile") return "profile";
  if (pathname === "/dashboard/sessions" || pathname === "/dashboard/history") {
    return "history";
  }
  if (pathname === "/dashboard/billing") return "billing";
  if (
    pathname === "/dashboard/update-password" ||
    pathname === "/dashboard/password"
  ) {
    return "password";
  }
  if (pathname === "/dashboard/settings") return "settings";
  if (pathname === "/dashboard/support") return "support";
  if (pathname === "/dashboard/demo") return "demo";
  if (pathname === "/dashboard/review") return "review";
  return "overview";
}

function getDashboardTabPath(tab: DashboardTab): string {
  switch (tab) {
    case "agent":
      return "/dashboard/agent";
    case "profile":
      return "/dashboard/profile";
    case "knowledge":
      return "/dashboard/knowledge";
    case "history":
      return "/dashboard/sessions";
    case "billing":
      return "/dashboard/billing";
    case "password":
      return "/dashboard/update-password";
    case "settings":
      return "/dashboard/settings";
    case "support":
      return "/dashboard/support";
    case "demo":
      return "/dashboard/demo";
    case "review":
      return "/dashboard/review";
    default:
      return "/dashboard";
  }
}

export default function App() {
  const [view, setView] = useState<RootView>(getViewFromLocation);
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>(
    getInitialDashboardTab
  );
  const [portalInitialView, setPortalInitialView] = useState<PortalSubView>(
    getPortalSubViewFromLocation
  );
  const [user, setUser] = useState<UserAccount | null>(null);
  const [authHydrated, setAuthHydrated] = useState(false);
  const [tokenState, setTokenState] = useState<SessionTokenState | null>(null);
  const [userCredits, setUserCredits] = useState<UserCreditSnapshot | null>(null);
  const [pendingCredits, setPendingCredits] = useState<{
    minutes: number;
    captures: number;
    planType: string;
    paymentStatus: string;
  } | null>(null);
  const [profile, setProfile] = useState<TargetProfile>(DEFAULT_PROFILE);
  const [latestRelease, setLatestRelease] = useState<AppReleaseInfo | null>(null);
  const [pendingCheckoutPlan, setPendingCheckoutPlan] =
    useState<CheckoutPlanPayload | null>(() => getPendingCheckoutPlan());

  const [attemptedUrl, setAttemptedUrl] = useState<string>(getCurrentAttemptedUrl);
  const [pendingScrollSection, setPendingScrollSection] = useState<string | null>(
    null
  );

  // Strict URL guard: if an unauthenticated user hits /dashboard/*, rewrite browser URL cleanly to /login
  useEffect(() => {
    if (!authHydrated) return;
    if (view === "dashboard" && !user && typeof window !== "undefined" && !isDesktopApp()) {
      if (window.location.pathname !== "/login") {
        window.history.replaceState({}, "", "/login");
      }
    }
  }, [authHydrated, view, user]);

  // Keep view synced with browser Back/Forward navigation
  useEffect(() => {
    const onPopState = () => {
      const nextView = getViewFromLocation();
      setAttemptedUrl(getCurrentAttemptedUrl());
      setView(nextView);
      setDashboardTab(getInitialDashboardTab());
      if (nextView === "portal") {
        setPortalInitialView(getPortalSubViewFromLocation());
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Scroll smoothly to requested landing section after returning from 404 or other views
  useEffect(() => {
    if (view !== "landing" || !pendingScrollSection) return;
    const sectionId = pendingScrollSection;
    setPendingScrollSection(null);
    const frameId = window.requestAnimationFrame(() => {
      const el = document.getElementById(sectionId);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [view, pendingScrollSection]);

  // Hydrate workspace state silently on startup, NEVER auto-generating or auto-authenticating tokens
  useEffect(() => {
    let active = true;
    const desktop = isDesktopApp();
    const startsInSoftware = desktop || getViewFromLocation() === "software";

    if (startsInSoftware) {
      clearOverlayAuthStorage();
      setTokenState(null);
    }

    void hydrateWorkspaceState(DEFAULT_PROFILE, {
      skipAuthToken: startsInSoftware,
    })
      .then((state) => {
        if (!active) return;
        if (state.release) {
          setLatestRelease(state.release);
        } else {
          void fetchLatestSoftwareRelease(false).then((rel) => {
            if (active && rel) setLatestRelease(rel);
          });
        }
        if (state.user) {
          setUser(state.user);
          if (state.user.role === "agent") {
            setDashboardTab((prev) =>
              AGENT_SIDEBAR_TABS.includes(prev as (typeof AGENT_SIDEBAR_TABS)[number])
                ? prev
                : "agent"
            );
          }
        } else {
          setUser(null);
        }
        if (!startsInSoftware && state.token && isSessionTokenValid48h(state.token)) {
          setTokenState(state.token);
        } else if (!startsInSoftware) {
          setTokenState(null);
        }
        if (state.profile) setProfile(sanitizeProfile(state.profile));
        if (state.credits) setUserCredits(state.credits);
      })
      .catch((err) => {
        console.error("[Crackpilot App] Workspace hydration failed:", err);
      })
      .finally(() => {
        if (active) setAuthHydrated(true);
      });

    // Also hydrate pendingCredits & userCredits from /api/auth/me if API is available
    if (!startsInSoftware) {
      void probeApiAvailable().then((available) => {
        if (!active || !available) return;
        void fetch(apiUrl("/api/auth/me"), { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (
              d: {
                credits?: UserCreditSnapshot | null;
                pendingCredits?: {
                  minutes: number;
                  captures: number;
                  planType: string;
                  paymentStatus: string;
                } | null;
              } | null
            ) => {
              if (!active || !d) return;
              if (d.credits) {
                setUserCredits(d.credits);
              }
              if (d.pendingCredits) {
                setPendingCredits(d.pendingCredits);
              }
            }
          )
          .catch(() => {});
      });
    }

    const unsubLocal = subscribeLocalSync((msg) => {
      if (msg.token !== undefined && !startsInSoftware) {
        setTokenState(
          msg.token && isSessionTokenValid48h(msg.token) ? msg.token : null
        );
      }
      if (msg.credits !== undefined) {
        setUserCredits(msg.credits);
      }
      if (msg.profile) setProfile(sanitizeProfile(msg.profile));
    });

    // Only open SSE when /api/health confirms a real Express backend is running.
    let sse: EventSource | null = null;
    void probeBackendHealth().then((healthy) => {
      if (!active || !healthy) return;
      try {
        const eventsUrl = apiUrl("/api/events");
        sse = new EventSource(eventsUrl);
        sse.onmessage = (ev) => {
          try {
            const msg = JSON.parse(ev.data) as {
              type?: string;
              token?: SessionTokenState | null;
              tokenValue?: string;
              quota?: AccountQuotaSnapshot;
              profile?: TargetProfile;
            };
            // Never auto-authenticate the software overlay via SSE broadcast on launch
            if (msg.token !== undefined && !startsInSoftware) {
              setTokenState(
                msg.token && isSessionTokenValid48h(msg.token) ? msg.token : null
              );
            }
            if (msg.type === "quota_updated" && msg.quota && msg.tokenValue) {
              setTokenState((prev) =>
                prev && prev.token === msg.tokenValue
                  ? { ...prev, quota: msg.quota }
                  : prev
              );
            }
            if (msg.type === "account_revoked" && msg.tokenValue) {
              setTokenState((prev) =>
                prev && prev.token === msg.tokenValue ? null : prev
              );
            }
            if (msg.profile) setProfile(sanitizeProfile(msg.profile));
          } catch (parseErr) {
            console.warn(
              "[Crackpilot App SSE] Malformed event payload:",
              parseErr
            );
          }
        };
        sse.onerror = () => {
          sse?.close();
          sse = null;
        };
      } catch {
        sse = null;
      }
    });

    return () => {
      active = false;
      unsubLocal();
      sse?.close();
    };
  }, []);

  const navigateClean = (nextView: RootView, nextPath = "/") => {
    if (typeof window !== "undefined" && !isDesktopApp()) {
      const currentFull = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (currentFull !== nextPath) {
        window.history.pushState({}, "", nextPath);
      }
    }
    setView(nextView);
  };

  const navigateToLandingSection = (sectionId: string) => {
    const targetUrl = `/#${sectionId}`;
    if (typeof window !== "undefined" && !isDesktopApp()) {
      window.history.pushState({}, "", targetUrl);
    }
    setPendingScrollSection(sectionId);
    setView("landing");
  };

  const handleDashboardTabChange = (nextTab: DashboardTab) => {
    // Strictly isolate Agent Partners to their 5 allowed tabs
    const safeTab: DashboardTab =
      user?.role === "agent" &&
      !AGENT_SIDEBAR_TABS.includes(
        nextTab as (typeof AGENT_SIDEBAR_TABS)[number]
      )
        ? "agent"
        : nextTab;

    setDashboardTab(safeTab);
    if (typeof window !== "undefined" && !isDesktopApp()) {
      const targetPath = getDashboardTabPath(safeTab);
      if (window.location.pathname !== targetPath) {
        window.history.replaceState({}, "", targetPath);
      }
    }
  };

  const openPortalPath = (path: string) => {
    if (typeof window !== "undefined" && !isDesktopApp()) {
      if (window.location.pathname !== path) {
        window.history.replaceState({}, "", path);
      }
    }
    setPortalInitialView(getPortalSubViewFromLocation());
    setView("portal");
  };

  const handleLogout = async () => {
    await logoutAccount();
    setUser(null);
    setUserCredits(null);
    setPendingCredits(null);
    navigateClean("landing", "/");
  };

  const handleAccountDeleted = () => {
    clearOverlayAuthStorage();
    setUser(null);
    setTokenState(null);
    setUserCredits(null);
    setPendingCredits(null);
    setProfile({ ...DEFAULT_PROFILE });
    setDashboardTab("overview");
    navigateClean("login", "/login");
  };

  // Restrict agents from accessing /admin license console, and wait for session hydration cleanly
  if (view === "admin") {
    if (!authHydrated) {
      return (
        <div className="min-h-screen bg-[#050709] text-white flex items-center justify-center p-6">
          <div className="text-center space-y-3">
            <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-[#c6f527] text-sm font-extrabold text-[#050709]">
              C
            </div>
            <p className="text-sm font-semibold text-white">Verifying session...</p>
            <p className="text-xs text-zinc-400">Checking Crackpilot admin clearance</p>
          </div>
        </div>
      );
    }
    if (user?.role === "agent") {
      return (
        <Dashboard
          user={user}
          activeTab="agent"
          onTabChange={handleDashboardTabChange}
          tokenState={tokenState}
          userCredits={userCredits}
          onUserCreditsChange={setUserCredits}
          pendingCredits={pendingCredits}
          onPendingCreditsChange={setPendingCredits}
          profile={profile}
          onTokenChange={setTokenState}
          onProfileChange={setProfile}
          latestRelease={latestRelease}
          onUserVersionUpdated={(patch) =>
            setUser((prev) => (prev ? { ...prev, ...patch } : prev))
          }
          onOpenSoftware={() => setView("software")}
          onLogout={() => void handleLogout()}
          onGoHome={() => navigateClean("landing", "/")}
        />
      );
    }
    return (
      <AdminPanel
        currentUser={user}
        onRedirectDashboard={() => {
          setDashboardTab("overview");
          navigateClean("dashboard", "/dashboard");
        }}
        onOpenReferralPortal={() => openPortalPath("/admin/dashboard")}
        onGoHome={() => navigateClean("landing", "/")}
      />
    );
  }

  if (view === "portal") {
    return (
      <ReferralPortal
        initialView={portalInitialView}
        onNavigatePath={(path) => {
          if (typeof window !== "undefined" && !isDesktopApp()) {
            if (window.location.pathname !== path) {
              window.history.replaceState({}, "", path);
            }
          }
        }}
        onBackHome={() => navigateClean("landing", "/")}
        onOpenLicenseAdmin={() => navigateClean("admin", "/admin")}
      />
    );
  }

  if (view === "software") {
    return (
      <ErrorBoundary fallbackTitle="Authenticate Crackpilot — Recovery">
        <SoftwareOverlay
          tokenState={tokenState}
          profile={profile}
          onTokenChange={setTokenState}
          onProfileChange={setProfile}
          onGoDashboard={() => {
            if (user?.role === "agent") {
              setDashboardTab("agent");
              navigateClean("dashboard", "/dashboard/agent");
            } else {
              setDashboardTab("overview");
              navigateClean("dashboard", "/dashboard");
            }
          }}
        />
      </ErrorBoundary>
    );
  }

  if (view === "reset_password") {
    return (
      <ResetPasswordView
        onBackHome={() => navigateClean("landing", "/")}
        onGoLogin={() => navigateClean("login", "/login")}
      />
    );
  }

  if (view === "login") {
    return (
      <LoginView
        onBackHome={() => navigateClean("landing", "/")}
        onLoginSuccess={(loggedInUser) => {
          setUser(loggedInUser);
          void fetchUserCredits(loggedInUser.email, tokenState?.token).then(
            setUserCredits
          );
          if (loggedInUser.role === "agent") {
            setDashboardTab("agent");
            navigateClean("dashboard", "/dashboard/agent");
          } else {
            setDashboardTab("overview");
            navigateClean("dashboard", "/dashboard");
          }
        }}
        onLaunchSoftware={() => setView("software")}
        onOpenReferralPortal={() => openPortalPath("/portal/login")}
      />
    );
  }

  if (view === "dashboard") {
    if (!authHydrated) {
      return (
        <div className="min-h-screen bg-[#050709] text-white flex items-center justify-center p-6">
          <div className="text-center space-y-3">
            <div className="mx-auto flex h-9 w-9 items-center justify-center rounded-lg bg-[#c6f527] text-sm font-extrabold text-[#050709]">
              C
            </div>
            <p className="text-sm font-semibold text-white">Verifying session...</p>
            <p className="text-xs text-zinc-400">Checking Crackpilot login status</p>
          </div>
        </div>
      );
    }

    if (!user) {
      return (
        <LoginView
          notice="Please sign in with your email and saved password to access the Dashboard."
          onBackHome={() => navigateClean("landing", "/")}
          onLoginSuccess={(loggedInUser) => {
            setUser(loggedInUser);
            void fetchUserCredits(loggedInUser.email, tokenState?.token).then(
              setUserCredits
            );
            if (loggedInUser.role === "agent") {
              setDashboardTab("agent");
              navigateClean("dashboard", "/dashboard/agent");
            } else {
              navigateClean("dashboard", getDashboardTabPath(dashboardTab));
            }
          }}
          onLaunchSoftware={() => setView("software")}
          onOpenReferralPortal={() => openPortalPath("/portal/login")}
        />
      );
    }

    const resolvedTab: DashboardTab =
      user?.role === "agent" &&
      !AGENT_SIDEBAR_TABS.includes(
        dashboardTab as (typeof AGENT_SIDEBAR_TABS)[number]
      )
        ? "agent"
        : dashboardTab;

    return (
      <Dashboard
        user={user}
        activeTab={resolvedTab}
        onTabChange={handleDashboardTabChange}
        tokenState={tokenState}
        userCredits={userCredits}
        onUserCreditsChange={setUserCredits}
        pendingCredits={pendingCredits}
        onPendingCreditsChange={setPendingCredits}
        profile={profile}
        pendingCheckoutPlan={pendingCheckoutPlan}
        onClearPendingCheckoutPlan={() => {
          savePendingCheckoutPlan(null);
          setPendingCheckoutPlan(null);
        }}
        onTokenChange={setTokenState}
        onProfileChange={setProfile}
        latestRelease={latestRelease}
        onUserVersionUpdated={(patch) =>
          setUser((prev) => (prev ? { ...prev, ...patch } : prev))
        }
        onOpenSoftware={() => setView("software")}
        onLogout={() => void handleLogout()}
        onAccountDeleted={handleAccountDeleted}
        onGoHome={() => navigateClean("landing", "/")}
      />
    );
  }

  if (view === "not_found") {
    return (
      <NotFoundPage
        attemptedUrl={attemptedUrl}
        isLoggedIn={Boolean(user)}
        onGoHome={() => {
          navigateClean("landing", "/");
          window.scrollTo({ top: 0, behavior: "smooth" });
        }}
        onNavigateSection={navigateToLandingSection}
        onGoLogin={() => navigateClean("login", "/login")}
        onGoDashboard={() => {
          if (user?.role === "agent") {
            setDashboardTab("agent");
            navigateClean("dashboard", "/dashboard/agent");
          } else {
            setDashboardTab("overview");
            navigateClean("dashboard", "/dashboard");
          }
        }}
        onOpenPartners={() => openPortalPath("/portal/login")}
      />
    );
  }

  return (
    <LandingPage
      isLoggedIn={Boolean(user)}
      onGoLogin={() => navigateClean("login", "/login")}
      onGoDashboard={() => {
        if (user?.role === "agent") {
          setDashboardTab("agent");
          navigateClean("dashboard", "/dashboard/agent");
        } else {
          setDashboardTab("overview");
          navigateClean("dashboard", "/dashboard");
        }
      }}
      onOpenTestingLab={() => {
        setDashboardTab("knowledge");
        navigateClean("dashboard", "/dashboard/knowledge");
      }}
      onOpenSoftware={() => setView("software")}
      onCheckoutPlan={(plan) => {
        savePendingCheckoutPlan(plan);
        setPendingCheckoutPlan(plan);
        if (user) {
          setDashboardTab("billing");
          navigateClean("dashboard", "/dashboard/billing");
        } else {
          setView("login");
        }
      }}
    />
  );
}
