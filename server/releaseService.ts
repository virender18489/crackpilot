import fs from "fs";
import type { IncomingMessage } from "http";
import path from "path";
import { fileURLToPath } from "url";
import {
  getFirestoreAgentAppVersionInfo,
  getFirestoreAppRelease,
  getFirestoreUserAppVersionInfo,
  isFirebaseConfigured,
  recordFirestoreAgentAppVersion,
  recordFirestoreUserAppVersion,
  saveFirestoreAppRelease,
} from "../api/_firebase.ts";
import {
  DEFAULT_FALLBACK_MAC_URL,
  DEFAULT_FALLBACK_WINDOWS_URL,
  GITHUB_STUDIO_RELEASES_API,
  compareSemver,
  normalizeSemver,
  type AppReleaseInfo,
} from "../src/lib/appRelease.ts";
import {
  getLocalAgentAppVersionInfo,
  recordLocalAgentAppVersion,
} from "./agentStore.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RELEASE_CACHE_TTL_MS = 5 * 60 * 1000;
const GITHUB_FETCH_TIMEOUT_MS = 2500;

export interface ClientVersionTelemetry {
  installedAppVersion: string | null;
  lastUpdatedAt: string | null;
  acknowledgedVersion: string | null;
  pendingUpdateVersion: string | null;
}

interface PersistedReleaseState {
  override: {
    latestVersion: string;
    releaseNotes: string;
    windowsUrl: string;
    macUrl: string;
    updatedAt: string;
    updatedBy?: string;
    adminOverride: boolean;
  } | null;
  telemetryByKey: Record<string, ClientVersionTelemetry>;
}

const DEFAULT_STATE_PATH = process.env.VERCEL
  ? "/tmp/crackpilot-data/app-release-state.json"
  : path.resolve(__dirname, "data", "app-release-state.json");

let activeStatePath = DEFAULT_STATE_PATH;
let stateCache: PersistedReleaseState | null = null;
let githubCache: {
  fetchedAt: number;
  data: {
    latestVersion: string;
    releaseNotes: string;
    windowsUrl: string;
    macUrl: string;
    publishedAt: string | null;
  } | null;
} | null = null;

function readPackageVersionFallback(): string {
  try {
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const parsed = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      version?: string;
    };
    return normalizeSemver(parsed.version) || "1.0.13";
  } catch {
    return "1.0.13";
  }
}

function loadState(): PersistedReleaseState {
  if (stateCache) return stateCache;
  try {
    if (fs.existsSync(activeStatePath)) {
      const parsed = JSON.parse(
        fs.readFileSync(activeStatePath, "utf8")
      ) as Partial<PersistedReleaseState>;
      stateCache = {
        override: parsed.override ?? null,
        telemetryByKey:
          parsed.telemetryByKey && typeof parsed.telemetryByKey === "object"
            ? parsed.telemetryByKey
            : {},
      };
      return stateCache;
    }
  } catch {
    // Recreate clean state
  }
  stateCache = { override: null, telemetryByKey: {} };
  return stateCache;
}

function saveState(next: PersistedReleaseState): void {
  stateCache = next;
  try {
    fs.mkdirSync(path.dirname(activeStatePath), { recursive: true });
    fs.writeFileSync(activeStatePath, JSON.stringify(next, null, 2), "utf8");
  } catch {
    // Ephemeral / read-only FS fallback
  }
}

export function configureReleaseStorePathForTest(customPath: string | null): void {
  activeStatePath = customPath || DEFAULT_STATE_PATH;
  stateCache = null;
  githubCache = null;
}

export function resetReleaseStoreForTest(): void {
  stateCache = { override: null, telemetryByKey: {} };
  githubCache = null;
  saveState(stateCache);
}

export function clearReleaseCache(): void {
  githubCache = null;
}

export function extractAppVersionFromRequest(
  req: IncomingMessage,
  body?: Record<string, unknown> | null
): string | null {
  const headerRaw =
    req.headers["x-crackpilot-version"] ??
    req.headers["X-Crackpilot-Version".toLowerCase()];
  const headerVal = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
  if (typeof headerVal === "string") {
    const normalized = normalizeSemver(headerVal);
    if (normalized) return normalized;
  }

  if (body && typeof body.appVersion === "string") {
    const normalized = normalizeSemver(body.appVersion);
    if (normalized) return normalized;
  }

  try {
    const url = new URL(req.url || "/", "http://localhost");
    const qVer = url.searchParams.get("appVersion");
    if (qVer) {
      const normalized = normalizeSemver(qVer);
      if (normalized) return normalized;
    }
  } catch {
    // ignore URL parse issues
  }

  return null;
}

async function fetchGithubLatestRelease(forceRefresh = false): Promise<{
  latestVersion: string;
  releaseNotes: string;
  windowsUrl: string;
  macUrl: string;
  publishedAt: string | null;
} | null> {
  if (
    !forceRefresh &&
    githubCache &&
    Date.now() - githubCache.fetchedAt < RELEASE_CACHE_TTL_MS
  ) {
    return githubCache.data;
  }

  // Avoid real network calls when tests intentionally run isolated offline checks
  if (process.env.CRACKPILOT_DISABLE_GITHUB_RELEASE_FETCH === "1") {
    githubCache = { fetchedAt: Date.now(), data: null };
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GITHUB_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(GITHUB_STUDIO_RELEASES_API, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "Crackpilot-Release-Tracker/1.0",
      },
      signal: controller.signal,
    });
    if (!resp.ok) {
      githubCache = { fetchedAt: Date.now(), data: null };
      return null;
    }
    const payload = (await resp.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      published_at?: string;
      html_url?: string;
      assets?: Array<{ name?: string; browser_download_url?: string }>;
    };
    const version = normalizeSemver(payload.tag_name || payload.name || "");
    if (!version) {
      githubCache = { fetchedAt: Date.now(), data: null };
      return null;
    }
    const assets = Array.isArray(payload.assets) ? payload.assets : [];
    const winAsset = assets.find((a) =>
      /\.exe$/i.test(String(a?.name || ""))
    );
    const macAsset = assets.find((a) =>
      /\.(dmg|pkg|zip)$/i.test(String(a?.name || "")) &&
      /mac|darwin|arm64|x64/i.test(String(a?.name || ""))
    ) || assets.find((a) => /\.dmg$/i.test(String(a?.name || "")));

    const data = {
      latestVersion: version,
      releaseNotes:
        typeof payload.body === "string"
          ? payload.body.trim().slice(0, 600)
          : "",
      windowsUrl:
        winAsset?.browser_download_url ||
        payload.html_url ||
        DEFAULT_FALLBACK_WINDOWS_URL,
      macUrl:
        macAsset?.browser_download_url ||
        payload.html_url ||
        DEFAULT_FALLBACK_MAC_URL,
      publishedAt:
        typeof payload.published_at === "string" ? payload.published_at : null,
    };
    githubCache = { fetchedAt: Date.now(), data };
    return data;
  } catch {
    githubCache = { fetchedAt: Date.now(), data: null };
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Unified release resolver: fetches GitHub latest release (5-min cache) and
 * merges with Firestore `config/app_release` (plus local override store fallback).
 */
export async function getLatestSoftwareRelease(
  forceRefresh = false
): Promise<AppReleaseInfo> {
  const pkgFallback = readPackageVersionFallback();
  const [gh, fbOverride] = await Promise.all([
    fetchGithubLatestRelease(forceRefresh),
    isFirebaseConfigured()
      ? getFirestoreAppRelease().catch(() => null)
      : Promise.resolve(null),
  ]);
  const localOverride = loadState().override;
  const stored = fbOverride || localOverride;
  const storedSource: "firestore" | "fallback" = fbOverride
    ? "firestore"
    : "fallback";
  const storedVersion = stored ? normalizeSemver(stored.latestVersion) : null;

  if (stored && storedVersion) {
    if (gh && compareSemver(gh.latestVersion, storedVersion) > 0) {
      // Newer GitHub tag published after admin override -> promote GitHub tag while inheriting configured notes/urls if blank
      return {
        latestVersion: gh.latestVersion,
        releaseNotes: gh.releaseNotes || stored.releaseNotes || "",
        windowsUrl: gh.windowsUrl || stored.windowsUrl || DEFAULT_FALLBACK_WINDOWS_URL,
        macUrl: gh.macUrl || stored.macUrl || DEFAULT_FALLBACK_MAC_URL,
        publishedAt: gh.publishedAt,
        updatedAt: gh.publishedAt || stored.updatedAt,
        adminOverride: false,
        source: "merged",
      };
    }
    return {
      latestVersion: storedVersion,
      releaseNotes: stored.releaseNotes || gh?.releaseNotes || "",
      windowsUrl:
        stored.windowsUrl || gh?.windowsUrl || DEFAULT_FALLBACK_WINDOWS_URL,
      macUrl: stored.macUrl || gh?.macUrl || DEFAULT_FALLBACK_MAC_URL,
      publishedAt: gh?.publishedAt ?? null,
      updatedAt: stored.updatedAt || new Date().toISOString(),
      adminOverride: Boolean(stored.adminOverride ?? true),
      source: storedSource,
    };
  }

  if (gh) {
    return {
      latestVersion: gh.latestVersion,
      releaseNotes: gh.releaseNotes,
      windowsUrl: gh.windowsUrl,
      macUrl: gh.macUrl,
      publishedAt: gh.publishedAt,
      updatedAt: gh.publishedAt || new Date().toISOString(),
      adminOverride: false,
      source: "github",
    };
  }

  return {
    latestVersion: pkgFallback,
    releaseNotes: "",
    windowsUrl: DEFAULT_FALLBACK_WINDOWS_URL,
    macUrl: DEFAULT_FALLBACK_MAC_URL,
    publishedAt: null,
    updatedAt: new Date().toISOString(),
    adminOverride: false,
    source: "fallback",
  };
}

export async function saveAdminSoftwareRelease(params: {
  latestVersion: string;
  releaseNotes?: string;
  windowsUrl?: string;
  macUrl?: string;
  updatedBy?: string;
}): Promise<
  | { ok: true; release: AppReleaseInfo }
  | { ok: false; status: number; error: string }
> {
  const cleanVersion = normalizeSemver(params.latestVersion);
  if (!cleanVersion) {
    return {
      ok: false,
      status: 400,
      error: "Please enter a valid semantic version such as 1.0.12.",
    };
  }

  const nowIso = new Date().toISOString();
  const existing = await getLatestSoftwareRelease(false);
  const doc = {
    latestVersion: cleanVersion,
    releaseNotes:
      typeof params.releaseNotes === "string"
        ? params.releaseNotes.trim().slice(0, 600)
        : existing.releaseNotes || "",
    windowsUrl:
      typeof params.windowsUrl === "string" && params.windowsUrl.trim()
        ? params.windowsUrl.trim()
        : existing.windowsUrl || DEFAULT_FALLBACK_WINDOWS_URL,
    macUrl:
      typeof params.macUrl === "string" && params.macUrl.trim()
        ? params.macUrl.trim()
        : existing.macUrl || DEFAULT_FALLBACK_MAC_URL,
    updatedAt: nowIso,
    updatedBy: params.updatedBy || "Super Admin",
    adminOverride: true,
  };

  const state = loadState();
  state.override = doc;
  saveState(state);

  let savedToFirebase = false;
  if (isFirebaseConfigured()) {
    savedToFirebase = await saveFirestoreAppRelease(doc);
  }

  return {
    ok: true,
    release: {
      latestVersion: doc.latestVersion,
      releaseNotes: doc.releaseNotes,
      windowsUrl: doc.windowsUrl,
      macUrl: doc.macUrl,
      publishedAt: existing.publishedAt,
      updatedAt: doc.updatedAt,
      adminOverride: true,
      source: savedToFirebase ? "firestore" : "fallback",
    },
  };
}

function buildTelemetryKeys(params: {
  role?: "user" | "agent" | "admin" | "employee";
  userId?: string;
  email?: string;
  token?: string;
}): string[] {
  const keys: string[] = [];
  const email = (params.email || "").trim().toLowerCase();
  const id = (params.userId || "").trim();
  const token = (params.token || "").trim().toUpperCase();
  if (params.role === "agent" && id) keys.push(`agent:${id}`);
  if (email) keys.push(`email:${email}`);
  if (token) keys.push(`token:${token}`);
  return keys;
}

function readLocalTelemetry(params: {
  role?: "user" | "agent" | "admin" | "employee";
  userId?: string;
  email?: string;
  token?: string;
}): ClientVersionTelemetry {
  const state = loadState();
  for (const key of buildTelemetryKeys(params)) {
    const entry = state.telemetryByKey[key];
    if (entry) return entry;
  }
  return {
    installedAppVersion: null,
    lastUpdatedAt: null,
    acknowledgedVersion: null,
    pendingUpdateVersion: null,
  };
}

function writeLocalTelemetry(
  params: {
    role?: "user" | "agent" | "admin" | "employee";
    userId?: string;
    email?: string;
    token?: string;
  },
  update: {
    appVersion?: string | null;
    acknowledgedVersion?: string | null;
    pendingUpdateVersion?: string | null;
  }
): ClientVersionTelemetry {
  const keys = buildTelemetryKeys(params);
  const current = readLocalTelemetry(params);
  const nowIso = new Date().toISOString();
  const next: ClientVersionTelemetry = {
    installedAppVersion: update.appVersion
      ? update.appVersion
      : current.installedAppVersion,
    lastUpdatedAt: update.appVersion ? nowIso : current.lastUpdatedAt,
    acknowledgedVersion:
      update.acknowledgedVersion !== undefined
        ? update.acknowledgedVersion
        : current.acknowledgedVersion,
    pendingUpdateVersion:
      update.pendingUpdateVersion !== undefined
        ? update.pendingUpdateVersion
        : current.pendingUpdateVersion,
  };

  if (keys.length > 0) {
    const state = loadState();
    for (const k of keys) {
      state.telemetryByKey[k] = next;
    }
    saveState(state);
  }
  return next;
}

export async function recordClientAppVersionState(params: {
  role?: "user" | "agent" | "admin" | "employee";
  userId?: string;
  email?: string;
  token?: string;
  appVersion?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
}): Promise<ClientVersionTelemetry> {
  const normalizedApp = params.appVersion
    ? normalizeSemver(params.appVersion)
    : undefined;
  const normalizedAck =
    params.acknowledgedVersion === null
      ? null
      : params.acknowledgedVersion
        ? normalizeSemver(params.acknowledgedVersion)
        : undefined;
  const normalizedPending =
    params.pendingUpdateVersion === null
      ? null
      : params.pendingUpdateVersion
        ? normalizeSemver(params.pendingUpdateVersion)
        : undefined;

  const hasMutation =
    Boolean(normalizedApp) ||
    normalizedAck !== undefined ||
    normalizedPending !== undefined;

  if (params.role === "agent" && (params.userId || params.email)) {
    if (hasMutation) {
      recordLocalAgentAppVersion({
        agentId: params.userId,
        email: params.email,
        appVersion: normalizedApp,
        acknowledgedVersion: normalizedAck,
        pendingUpdateVersion: normalizedPending,
      });
    }
    const localState = writeLocalTelemetry(params, {
      appVersion: normalizedApp,
      acknowledgedVersion: normalizedAck,
      pendingUpdateVersion: normalizedPending,
    });
    if (isFirebaseConfigured() && hasMutation) {
      await recordFirestoreAgentAppVersion({
        agentId: params.userId,
        email: params.email,
        appVersion: normalizedApp,
        acknowledgedVersion: normalizedAck,
        pendingUpdateVersion: normalizedPending,
      });
    }
    return localState;
  }

  const localState = hasMutation
    ? writeLocalTelemetry(params, {
        appVersion: normalizedApp,
        acknowledgedVersion: normalizedAck,
        pendingUpdateVersion: normalizedPending,
      })
    : readLocalTelemetry(params);

  if (isFirebaseConfigured() && hasMutation && (params.email || params.token)) {
    await recordFirestoreUserAppVersion({
      email: params.email,
      token: params.token,
      appVersion: normalizedApp,
      acknowledgedVersion: normalizedAck,
      pendingUpdateVersion: normalizedPending,
    });
  }

  return localState;
}

export async function getClientAppVersionState(params: {
  role?: "user" | "agent" | "admin" | "employee";
  userId?: string;
  email?: string;
  token?: string;
}): Promise<ClientVersionTelemetry> {
  if (params.role === "agent") {
    const localAgent = getLocalAgentAppVersionInfo(
      params.userId || params.email || ""
    );
    const localTel = readLocalTelemetry(params);
    if (isFirebaseConfigured() && (params.userId || params.email)) {
      const fb = await getFirestoreAgentAppVersionInfo({
        agentId: params.userId,
        email: params.email,
      });
      if (fb && (fb.installedAppVersion || fb.acknowledgedVersion || fb.pendingUpdateVersion)) {
        return fb;
      }
    }
    return {
      installedAppVersion:
        localAgent?.installedAppVersion || localTel.installedAppVersion || null,
      lastUpdatedAt: localAgent?.lastUpdatedAt || localTel.lastUpdatedAt || null,
      acknowledgedVersion:
        localAgent?.acknowledgedVersion || localTel.acknowledgedVersion || null,
      pendingUpdateVersion:
        localAgent?.pendingUpdateVersion || localTel.pendingUpdateVersion || null,
    };
  }

  const localTel = readLocalTelemetry(params);
  if (isFirebaseConfigured() && (params.email || params.token)) {
    const fb = await getFirestoreUserAppVersionInfo({
      email: params.email,
      token: params.token,
    });
    if (fb) {
      // Pick the newer installed version if both exist
      const bestInstalled =
        fb.installedAppVersion && localTel.installedAppVersion
          ? compareSemver(fb.installedAppVersion, localTel.installedAppVersion) >= 0
            ? fb.installedAppVersion
            : localTel.installedAppVersion
          : fb.installedAppVersion || localTel.installedAppVersion || null;
      return {
        installedAppVersion: bestInstalled,
        lastUpdatedAt: fb.lastUpdatedAt || localTel.lastUpdatedAt || null,
        acknowledgedVersion:
          fb.acknowledgedVersion || localTel.acknowledgedVersion || null,
        pendingUpdateVersion:
          fb.pendingUpdateVersion || localTel.pendingUpdateVersion || null,
      };
    }
  }
  return localTel;
}
