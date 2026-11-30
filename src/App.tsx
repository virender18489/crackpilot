import { useEffect, useState } from "react";
import { AdminPanel } from "./components/AdminPanel";
import { Dashboard } from "./components/Dashboard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LandingPage } from "./components/LandingPage";
import { LoginView } from "./components/LoginView";
import {
  ReferralPortal,
  type PortalSubView,
} from "./components/ReferralPortal";
import { SoftwareOverlay } from "./components/SoftwareOverlay";
import { AGENT_SIDEBAR_TABS } from "./constants/agentTiers";
import { apiUrl, isDesktopApp } from "./lib/api";
import {
  clearOverlayAuthStorage,
  getPendingCheckoutPlan,
  hydrateWorkspaceState,
  isSessionTokenValid48h,
  logoutAccount,
  probeBackendHealth,
  savePendingCheckoutPlan,
  subscribeLocalSync,
} from "./lib/clientStore";
import type {
  AccountQuotaSnapshot,
  CheckoutPlanPayload,
  DashboardTab,
  RootView,
  SessionTokenState,
  TargetProfile,
  UserAccount,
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
    pathname === "/employee" ||
    pathname.startsWith("/employee/") ||
    pathname === "/admin/dashboard"
  );
}

function getPortalSubViewFromLocation(): PortalSubView {
  if (typeof window === "undefined") return "login";
  const pathname = (window.location?.pathname || "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (pathname === "/admin/dashboard") return "admin_dashboard";
  if (pathname === "/employee/add-user") return "employee_add_user";
  if (pathname === "/employee/wallet") return "employee_wallet";
  if (pathname === "/employee/password") return "employee_password";
  if (pathname === "/employee" || pathname === "/employee/dashboard") {
    return "employee_dashboard";
  }
  return "login";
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
    if (
      pathname === "/overlay" ||
      pathname === "/software" ||
      mode === "software"
    )
      return "software";
    if (
      pathname === "/dashboard" ||
      pathname === "/dashboard/agent" ||
      pathname === "/dashboard/knowledge" ||
      pathname === "/dashboard/profile" ||
      pathname === "/dashboard/history" ||
      pathname === "/dashboard/billing" ||
      pathname === "/dashboard/password" ||
      pathname === "/dashboard/update-password" ||
      pathname === "/dashboard/support" ||
      mode === "dashboard"
    )
      return "dashboard";
    if (pathname === "/login" || mode === "login") return "login";
    if (isDesktopApp()) return "software";
    return "landing";
  } catch {
    return isDesktopApp() ? "software" : "landing";
  }
}

function getInitialDashboardTab(): DashboardTab {
  if (typeof window === "undefined") return "overview";
  const pathname = (window.location?.pathname || "/")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (pathname === "/dashboard/agent") return "agent";
  if (pathname === "/dashboard/knowledge") return "knowledge";
  if (pathname === "/dashboard/profile") return "profile";
  if (pathname === "/dashboard/history") return "history";
  if (pathname === "/dashboard/billing") return "billing";
  if (
    pathname === "/dashboard/update-password" ||
    pathname === "/dashboard/password"
  ) {
    return "password";
  }
  if (pathname === "/dashboard/support") return "support";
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
      return "/dashboard/history";
    case "billing":
      return "/dashboard/billing";
    case "password":
      return "/dashboard/update-password";
    case "support":
      return "/dashboard/support";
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
  const [tokenState, setTokenState] = useState<SessionTokenState | null>(null);
  const [pendingCredits, setPendingCredits] = useState<{
    minutes: number;
    captures: number;
    planType: string;
    paymentStatus: string;
  } | null>(null);
  const [profile, setProfile] = useState<TargetProfile>(DEFAULT_PROFILE);
  const [pendingCheckoutPlan, setPendingCheckoutPlan] =
    useState<CheckoutPlanPayload | null>(() => getPendingCheckoutPlan());

  // Keep view synced with browser Back/Forward navigation
  useEffect(() => {
    const onPopState = () => {
      const nextView = getViewFromLocation();
      setView(nextView);
      setDashboardTab(getInitialDashboardTab());
      if (nextView === "portal") {
        setPortalInitialView(getPortalSubViewFromLocation());
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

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
        if (state.user) {
          setUser(state.user);
          if (state.user.role === "agent") {
            setDashboardTab((prev) =>
              AGENT_SIDEBAR_TABS.includes(prev as (typeof AGENT_SIDEBAR_TABS)[number])
                ? prev
                : "agent"
            );
          }
        }
        if (!startsInSoftware && state.token && isSessionTokenValid48h(state.token)) {
          setTokenState(state.token);
        } else if (!startsInSoftware) {
          setTokenState(null);
        }
        if (state.profile) setProfile(sanitizeProfile(state.profile));
      })
      .catch((err) => {
        console.error("[Crackpilot App] Workspace hydration failed:", err);
      });

    // Also hydrate pendingCredits from /api/auth/me if backend is available
    if (!startsInSoftware) {
      void probeBackendHealth().then((healthy) => {
        if (!active || !healthy) return;
        void fetch(apiUrl("/api/auth/me"), { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (
              d: {
                pendingCredits?: {
                  minutes: number;
                  captures: number;
                  planType: string;
                  paymentStatus: string;
                } | null;
              } | null
            ) => {
              if (!active || !d) return;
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
    if (
      typeof window !== "undefined" &&
      window.location.pathname !== nextPath &&
      !isDesktopApp()
    ) {
      window.history.replaceState({}, "", nextPath);
    }
    setView(nextView);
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
    setPendingCredits(null);
    navigateClean("landing", "/");
  };

  // Restrict agents from accessing /admin license console
  if (view === "admin") {
    if (user?.role === "agent") {
      return (
        <Dashboard
          user={user}
          activeTab="agent"
          onTabChange={handleDashboardTabChange}
          tokenState={tokenState}
          pendingCredits={pendingCredits}
          onPendingCreditsChange={setPendingCredits}
          profile={profile}
          onTokenChange={setTokenState}
          onProfileChange={setProfile}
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

  if (view === "login") {
    return (
      <LoginView
        onBackHome={() => navigateClean("landing", "/")}
        onLoginSuccess={(loggedInUser) => {
          setUser(loggedInUser);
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
        onOpenSoftware={() => setView("software")}
        onLogout={() => void handleLogout()}
        onGoHome={() => navigateClean("landing", "/")}
      />
    );
  }

  return (
    <LandingPage
      isLoggedIn={Boolean(user)}
      onGoLogin={() => setView("login")}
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
