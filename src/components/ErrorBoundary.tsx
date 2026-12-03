import React from "react";
import { getBundledAppVersion } from "../lib/appRelease";
import { clearOverlayAuthStorage } from "../lib/clientStore";

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: "" };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Unexpected application error.";
    return {
      hasError: true,
      errorMessage: message,
    };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error("[Crackpilot ErrorBoundary] Caught runtime error:", error, info);
  }

  handleRecover = () => {
    try {
      clearOverlayAuthStorage();
    } catch {
      // Ignore storage cleanup errors
    }
    this.setState({ hasError: false, errorMessage: "" });
  };

  handleHardReload = () => {
    try {
      clearOverlayAuthStorage();
    } catch {
      // Ignore storage cleanup errors
    }
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen w-full bg-zinc-950 text-zinc-100 flex flex-col">
        <header className="flex h-10 shrink-0 items-center justify-between border-b border-white/10 bg-[#111111] px-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-5 w-5 items-center justify-center rounded bg-lime-400 text-[11px] font-bold text-zinc-950 shadow-[0_0_25px_rgba(163,230,53,0.3)]">
              C
            </span>
            <span className="text-xs font-semibold tracking-tight text-white">
              Crackpilot
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-zinc-900 border border-white/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-lime-400">
              <span>v{getBundledAppVersion()}</span>
              <span className="text-zinc-500">•</span>
              <span className="text-emerald-300 font-normal">live</span>
            </span>
          </div>
        </header>

        <div className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#111111] p-6 space-y-4 shadow-2xl">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-white">
                {this.props.fallbackTitle || "Crackpilot Recovery Mode"}
              </h2>
              <p className="text-xs text-zinc-400">
                A runtime error occurred during initialization. Resetting will
                return cleanly to the Authenticate Crackpilot screen.
              </p>
            </div>

            {this.state.errorMessage && (
              <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 font-mono text-xs text-rose-300 break-words">
                {this.state.errorMessage}
              </p>
            )}

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={this.handleRecover}
                className="flex-1 rounded-lg bg-lime-400 px-4 py-2 text-xs font-bold text-zinc-950 shadow-[0_0_20px_rgba(163,230,53,0.25)] hover:bg-lime-300 transition-colors cursor-pointer"
              >
                Return to Authenticate
              </button>
              <button
                type="button"
                onClick={this.handleHardReload}
                className="rounded-lg border border-white/10 bg-zinc-900 px-3.5 py-2 text-xs font-semibold text-zinc-200 hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                Reload App
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
