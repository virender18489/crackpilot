import { useState } from "react";
import { CheckCircle2, Download, Sparkles } from "lucide-react";
import { WINDOWS_EXE_FILENAME, WINDOWS_EXE_URL } from "../data/crackpilotPackages";
import {
  normalizeSemver,
  shouldShowSoftwareUpdateBanner,
} from "../lib/appRelease";
import { acknowledgeSoftwareUpdate } from "../lib/clientStore";
import type { AppReleaseInfo } from "../types";

interface SoftwareUpdateBannerProps {
  release: AppReleaseInfo | null;
  installedAppVersion?: string | null;
  acknowledgedVersion?: string | null;
  pendingUpdateVersion?: string | null;
  email?: string;
  token?: string;
  onVersionStateUpdated?: (patch: {
    installedAppVersion?: string | null;
    acknowledgedVersion?: string | null;
    pendingUpdateVersion?: string | null;
  }) => void;
}

export function SoftwareUpdateBanner({
  release,
  installedAppVersion,
  acknowledgedVersion,
  pendingUpdateVersion,
  email,
  token,
  onVersionStateUpdated,
}: SoftwareUpdateBannerProps) {
  const [submittingAck, setSubmittingAck] = useState(false);
  const [localPending, setLocalPending] = useState<string | null>(null);
  const [localAck, setLocalAck] = useState<string | null>(null);

  const effectiveAck = localAck ?? acknowledgedVersion ?? null;
  const effectivePending = localPending ?? pendingUpdateVersion ?? null;

  if (
    !release ||
    !shouldShowSoftwareUpdateBanner({
      latestVersion: release.latestVersion,
      installedAppVersion,
      acknowledgedVersion: effectiveAck,
    })
  ) {
    return null;
  }

  const latestClean = normalizeSemver(release.latestVersion) || release.latestVersion;
  const downloadHref = release.windowsUrl || WINDOWS_EXE_URL;
  const installedClean = normalizeSemver(installedAppVersion);

  const handleDownloadClick = () => {
    setLocalPending(latestClean);
    onVersionStateUpdated?.({ pendingUpdateVersion: latestClean });
    void acknowledgeSoftwareUpdate({
      pendingUpdateVersion: latestClean,
      email,
      token,
    });
  };

  const handleAlreadyUpdated = async () => {
    setSubmittingAck(true);
    try {
      const result = await acknowledgeSoftwareUpdate({
        acknowledgedVersion: latestClean,
        email,
        token,
      });
      setLocalAck(result?.acknowledgedVersion ?? latestClean);
      onVersionStateUpdated?.({
        acknowledgedVersion: result?.acknowledgedVersion ?? latestClean,
      });
    } finally {
      setSubmittingAck(false);
    }
  };

  return (
    <section
      data-testid="software-update-banner"
      className="relative overflow-hidden rounded-2xl border border-[#a3e635]/65 bg-[#09090b] p-5 shadow-[0_0_26px_rgba(163,230,53,0.14)]"
    >
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#a3e635]/50 bg-[#a3e635]/15 px-3 py-1 font-mono text-[11px] font-bold tracking-wide text-[#a3e635]">
              <Sparkles className="h-3 w-3" />
              <span>NEW UPDATE AVAILABLE • v{latestClean}</span>
            </span>
            {installedClean && (
              <span className="rounded-full border border-white/10 bg-zinc-900 px-2.5 py-0.5 font-mono text-[10px] text-zinc-400">
                Installed: v{installedClean}
              </span>
            )}
            {effectivePending === latestClean && (
              <span className="rounded-full border border-amber-400/35 bg-amber-400/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                Installer Started
              </span>
            )}
          </div>

          <p className="text-sm font-medium text-zinc-100 leading-relaxed">
            A new version of CrackPilot (
            <span className="font-mono font-bold text-[#a3e635]">
              v{latestClean}
            </span>
            ) is available with the latest speed &amp; stability improvements.
            Please update your app now.
          </p>

          {release.releaseNotes && (
            <p className="text-xs text-zinc-400 line-clamp-2">
              {release.releaseNotes}
            </p>
          )}

          <p className="text-[11px] text-zinc-400">
            Once you install and open{" "}
            <span className="font-mono text-zinc-200">v{latestClean}</span>,
            this notice will automatically disappear.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <a
            href={downloadHref}
            download={WINDOWS_EXE_FILENAME}
            rel="noopener noreferrer"
            onClick={handleDownloadClick}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#a3e635] px-4 py-2.5 text-xs font-extrabold text-[#09090b] shadow-[0_0_18px_rgba(163,230,53,0.3)] hover:bg-[#bef264] transition-all cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Update Now (Download v{latestClean})</span>
          </a>

          <button
            type="button"
            disabled={submittingAck}
            onClick={() => void handleAlreadyUpdated()}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-zinc-900/90 px-3.5 py-2.5 text-xs font-semibold text-zinc-300 hover:border-[#a3e635]/40 hover:text-white transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-[#a3e635]" />
            <span>
              {submittingAck ? "Saving..." : "I've Already Updated"}
            </span>
          </button>
        </div>
      </div>
    </section>
  );
}
