export interface AppReleaseInfo {
  latestVersion: string;
  releaseNotes: string;
  windowsUrl: string;
  macUrl: string;
  publishedAt: string | null;
  updatedAt: string;
  adminOverride?: boolean;
  source: "github" | "firestore" | "merged" | "fallback";
}

export const GITHUB_STUDIO_RELEASES_API =
  "https://api.github.com/repos/virender18489/crackpilot-studio/releases/latest";

export const DEFAULT_FALLBACK_WINDOWS_URL =
  "https://github.com/virender18489/crackpilot-studio/releases/latest/download/Crackpilot-Setup.exe";

export const DEFAULT_FALLBACK_MAC_URL =
  "https://github.com/virender18489/crackpilot-studio/releases/latest";

export function getBundledAppVersion(): string {
  try {
    if (typeof __APP_VERSION__ !== "undefined" && typeof __APP_VERSION__ === "string") {
      const normalized = normalizeSemver(__APP_VERSION__);
      if (normalized) return normalized;
    }
  } catch {
    // Server/test runtimes may not define Vite __APP_VERSION__
  }
  return "1.0.13";
}

/**
 * Parses a semantic version string (e.g. "v1.0.13" -> [1, 0, 13]).
 * Returns null if the string cannot be parsed cleanly.
 */
export function parseSemver(version?: string | null): [number, number, number] | null {
  if (typeof version !== "string") return null;
  const trimmed = version.trim().replace(/^v/i, "").split(/[-+]/)[0].trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] !== undefined ? Number(match[3]) : 0;
  if (![major, minor, patch].every((n) => Number.isInteger(n) && n >= 0)) {
    return null;
  }
  return [major, minor, patch];
}

export function normalizeSemver(version?: string | null): string | null {
  const parsed = parseSemver(version);
  if (!parsed) return null;
  return `${parsed[0]}.${parsed[1]}.${parsed[2]}`;
}

/**
 * Compares two semantic version strings.
 * - Returns -1 if `a < b` (or if `a` is missing/invalid while `b` is valid)
 * - Returns 0 if equal (or both invalid)
 * - Returns 1 if `a > b` (or if `b` is invalid while `a` is valid)
 */
export function compareSemver(a?: string | null, b?: string | null): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  for (let i = 0; i < 3; i++) {
    if (pa[i] < pb[i]) return -1;
    if (pa[i] > pb[i]) return 1;
  }
  return 0;
}

/**
 * Determines whether the Overview Update Banner should be displayed for a user/agent.
 * Hidden automatically once `installedAppVersion >= latestVersion` OR `acknowledgedVersion >= latestVersion`,
 * and reappears automatically whenever a newer `latestVersion` is published.
 */
export function shouldShowSoftwareUpdateBanner(params: {
  latestVersion?: string | null;
  installedAppVersion?: string | null;
  acknowledgedVersion?: string | null;
}): boolean {
  const latest = normalizeSemver(params.latestVersion);
  if (!latest) return false;

  const installed = normalizeSemver(params.installedAppVersion);
  if (installed && compareSemver(installed, latest) >= 0) {
    return false;
  }

  const ack = normalizeSemver(params.acknowledgedVersion);
  if (ack && compareSemver(ack, latest) >= 0) {
    return false;
  }

  return true;
}
