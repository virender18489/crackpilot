import { useEffect, useState } from "react";
import { AdminPanel } from "./components/AdminPanel";
import { Dashboard } from "./components/Dashboard";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { LandingPage } from "./components/LandingPage";
import { LoginView } from "./components/LoginView";
import { SoftwareOverlay } from "./components/SoftwareOverlay";
import { apiUrl, isDesktopApp } from "./lib/api";
import {
  clearOverlayAuthStorage,
  getPendingCheckoutPlan,
  hydrateWorkspaceState,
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

function getViewFromLocation(): RootView {
  if (typeof window === "undefined") return "landing";
  try {
    const pathname = (window.location?.pathname || "/")
      .replace(/\/+$/, "")
      .toLowerCase();
    const params = new URLSearchParams(window.location?.search || "");
    const mode = params.get("mode");

    if (pathname === "/admin" || mode === "admin") return "admin";
    if (pathname === "/overlay" || pathname === "/software" || mode === "software")
      return "software";
    if (
      pathname === "/dashboard" ||
      pathname === "/dashboard/knowledge" ||
      pathname === "/dashboard/profile" ||
      pathname === "/dashboard/history" ||
      pathname === "/dashboard/billing" ||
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
  if (pathname === "/dashboard/knowledge") return "knowledge";
  if (pathname === "/dashboard/profile") return "profile";
  if (pathname === "/dashboard/history") return "history";
  if (pathname === "/dashboard/billing") return "billing";
  return "overview";
}

function getDashboardTabPath(tab: DashboardTab): string {
  switch (tab) {
    case "profile":
      return "/dashboard/profile";
    case "knowledge":
      return "/dashboard/knowledge";
    case "history":
      return "/dashboard/history";
    case "billing":
      return "/dashboard/billing";
    default:
      return "/dashboard";
  }
}

export default function App() {
  const [view, setView] = useState<RootView>(getViewFromLocation);
  const [dashboardTab, setDashboardTab] = useState<DashboardTab>(
    getInitialDashboardTab
  );
  const [user, setUser] = useState<UserAccount | null>(null);
  const [tokenState, setTokenState] = useState<SessionTokenState | null>(null);
  const [profile, setProfile] = useState<TargetProfile>(DEFAULT_PROFILE);
  const [pendingCheckoutPlan, setPendingCheckoutPlan] =
    useState<CheckoutPlanPayload | null>(() => getPendingCheckoutPlan());

  // Keep view synced with browser Back/Forward navigation
  useEffect(() => {
    const onPopState = () => {
      setView(getViewFromLocation());
      setDashboardTab(getInitialDashboardTab());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Hydrate target profile silently on startup, NEVER auto-authenticating the software overlay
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
        if (state.user) setUser(state.user);
        if (!startsInSoftware && state.token) {
          setTokenState(state.token);
        }
        if (state.profile) setProfile(sanitizeProfile(state.profile));
      })
      .catch((err) => {
        console.error("[Crackpilot App] Workspace hydration failed:", err);
      });

    const unsubLocal = subscribeLocalSync((msg) => {
      if (msg.token !== undefined && !startsInSoftware) {
        setTokenState(msg.token);
      }
      if (msg.profile) setProfile(sanitizeProfile(msg.profile));
    });

    // Only open SSE when /api/health confirms a real Express backend is running.
    // Prevents MIME/HTML EventSource errors on Vercel static hosting & standalone Electron.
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
              setTokenState(msg.token);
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
          console.warn(
            "[Crackpilot App SSE] Stream error on",
            eventsUrl,
            "— closing."
          );
          sse?.close();
          sse = null;
        };
      } catch (err) {
        console.error(
          "[Crackpilot App SSE] Failed to initialize EventSource:",
          err
        );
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
    setDashboardTab(nextTab);
    if (typeof window !== "undefined" && !isDesktopApp()) {
      const targetPath = getDashboardTabPath(nextTab);
      if (window.location.pathname !== targetPath) {
        window.history.replaceState({}, "", targetPath);
      }
    }
  };

  const handleLogout = async () => {
    await logoutAccount();
    setUser(null);
    navigateClean("landing", "/");
  };

  if (view === "admin") {
    return (
      <AdminPanel
        currentUser={user}
        onRedirectDashboard={() => {
          setDashboardTab("overview");
          navigateClean("dashboard", "/");
        }}
        onGoHome={() => navigateClean("landing", "/")}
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
            setDashboardTab("overview");
            navigateClean("dashboard", "/");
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
          setDashboardTab("overview");
          navigateClean("dashboard", "/");
        }}
        onLaunchSoftware={() => setView("software")}
      />
    );
  }

  if (view === "dashboard") {
    return (
      <Dashboard
        user={user}
        activeTab={dashboardTab}
        onTabChange={handleDashboardTabChange}
        tokenState={tokenState}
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
        setDashboardTab("overview");
        navigateClean("dashboard", "/dashboard");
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
