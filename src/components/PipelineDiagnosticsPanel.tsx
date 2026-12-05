import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Globe,
  Mic,
  Play,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";
import { apiUrl, getApiBaseUrl } from "../lib/api";
import { PROMPT_VERSION } from "../../shared/answerPrompt";

export interface AudioInputDiagnostics {
  active: boolean;
  modeLabel: string;
  dbfs: number;
  rms: number;
  signalState: "Standby" | "Silence" | "Speech" | "Clipping";
  wsStatus: string;
  wsCloseCode: number | null;
  micError: string | null;
}

export interface PipelineWaterfallEntry {
  id: string;
  timestamp: string;
  source: "voice" | "typed" | "capture";
  // Step 1: Audio Input
  audioActive: boolean;
  audioMode: string;
  audioDbfs: number | null;
  audioWarning: string | null;
  // Step 2: Deepgram STT + question-filter
  sttMode: string;
  rawTranscript: string;
  cleanedTranscript: string;
  sttMs: number | null;
  wsStatus: string;
  wsCloseCode: number | null;
  filterStatus: "PASSED" | "BLOCKED";
  filterReason: string;
  // Step 3: Domain / Server
  backendHost: string;
  serverMs: number | null;
  gateMs: number | null;
  region: string | null;
  // Step 4: LLM API
  llmProvider: string | null;
  llmModel: string | null;
  httpStatus: number | null;
  ttftMs: number | null;
  serverTtftMs: number | null;
  totalMs: number | null;
  status: "streaming" | "ok" | "blocked" | "error";
  errorMessage: string | null;
}

export interface LiveSmokeCheckItem {
  ok: boolean;
  status: number;
  ms: number;
  ttftMs?: number | null;
  totalMs?: number;
  model?: string;
  detail?: string;
  error?: string;
}

export interface LiveSmokeTestResponse {
  ok: boolean;
  testedAt: string;
  clientRoundtripMs?: number;
  domain: {
    ok: boolean;
    region: string;
    runtime: string;
    totalDurationMs: number;
  };
  deepgram: LiveSmokeCheckItem;
  groq: LiveSmokeCheckItem;
  gemini: LiveSmokeCheckItem;
  firestore: LiveSmokeCheckItem;
}

interface PipelineDiagnosticsPanelProps {
  audioDiag: AudioInputDiagnostics;
  traces: PipelineWaterfallEntry[];
  onClearTraces: () => void;
  onQuickTest?: (question: string) => void;
  useSavedAnswers?: boolean;
  onToggleUseSavedAnswers?: (enabled: boolean) => void;
}

function StatusPill({
  ok,
  label,
}: {
  ok: boolean;
  label: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
        ok
          ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/35"
          : "bg-red-500/15 text-red-300 border border-red-500/35"
      }`}
    >
      {ok ? (
        <CheckCircle2 className="h-3 w-3 shrink-0" />
      ) : (
        <XCircle className="h-3 w-3 shrink-0" />
      )}
      <span>{label}</span>
    </span>
  );
}

export function PipelineDiagnosticsPanel({
  audioDiag,
  traces,
  onClearTraces,
  onQuickTest,
  useSavedAnswers = false,
  onToggleUseSavedAnswers,
}: PipelineDiagnosticsPanelProps) {
  const [runningSmoke, setRunningSmoke] = useState(false);
  const [smokeError, setSmokeError] = useState<string | null>(null);
  const [smokeResult, setSmokeResult] = useState<LiveSmokeTestResponse | null>(
    null
  );

  const handleRunSmokeTest = async () => {
    setRunningSmoke(true);
    setSmokeError(null);
    const t0 = performance.now();
    try {
      const target = apiUrl("/api/diagnostics/smoke");
      const resp = await fetch(target, {
        method: "GET",
        cache: "no-store",
      });
      const clientRoundtripMs = Math.round(performance.now() - t0);
      const raw = await resp.text();
      if (!raw.trim() || raw.trim().startsWith("<")) {
        throw new Error(
          `Non-JSON response (HTTP ${resp.status}) from ${target}`
        );
      }
      const parsed = JSON.parse(raw) as LiveSmokeTestResponse;
      setSmokeResult({ ...parsed, clientRoundtripMs });
    } catch (err) {
      setSmokeError(
        err instanceof Error ? err.message : "Live smoke check failed"
      );
    } finally {
      setRunningSmoke(false);
    }
  };

  // Map dBFS (-60..0) to 0..100 meter bar width
  const meterPct = audioDiag.active
    ? Math.max(2, Math.min(100, Math.round(((audioDiag.dbfs + 60) / 60) * 100)))
    : 0;

  return (
    <div className="shrink-0 max-h-[62vh] overflow-y-auto hud-scroll border-b border-slate-700/80 bg-[#070a0f]/98 p-3 text-xs text-slate-200 space-y-3">
      {/* Top Bar: Title + Live Smoke Button + Quick Test Shortcuts */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2">
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4 text-[#c6f527]" />
          <span className="font-semibold text-white">
            Pipeline &amp; Latency Inspector
          </span>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
            Target: &lt;500ms TTFW
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {onToggleUseSavedAnswers && (
            <button
              type="button"
              role="switch"
              aria-checked={useSavedAnswers}
              onClick={() => onToggleUseSavedAnswers(!useSavedAnswers)}
              title={
                useSavedAnswers
                  ? `Saved & cached answers from prompt ${PROMPT_VERSION} can be reused`
                  : "OFF: every question calls the live model directly"
              }
              className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[10px] font-semibold transition-colors cursor-pointer ${
                useSavedAnswers
                  ? "border-amber-400/60 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500 hover:text-white"
              }`}
            >
              <span>Use saved answers</span>
              <span
                className={`rounded px-1 py-0.2 font-mono text-[9px] uppercase ${
                  useSavedAnswers
                    ? "bg-amber-400/25 text-amber-200"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                {useSavedAnswers ? `ON (${PROMPT_VERSION})` : "OFF"}
              </span>
            </button>
          )}
          {onQuickTest && (
            <>
              <button
                type="button"
                onClick={() => onQuickTest("What is cybersecurity?")}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-[#c6f527]/50 hover:text-[#c6f527] cursor-pointer"
                title="Test short Cybersecurity question end-to-end"
              >
                Test Cybersecurity
              </button>
              <button
                type="button"
                onClick={() => onQuickTest("What is an API?")}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-[#c6f527]/50 hover:text-[#c6f527] cursor-pointer"
                title="Test short API question end-to-end"
              >
                Test API
              </button>
              <button
                type="button"
                onClick={() => onQuickTest("Explain React")}
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-200 hover:border-[#c6f527]/50 hover:text-[#c6f527] cursor-pointer"
                title="Test short React question end-to-end"
              >
                Test React
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void handleRunSmokeTest()}
            disabled={runningSmoke}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#c6f527]/60 bg-[#1a2610] px-2.5 py-1 text-[11px] font-semibold text-[#c6f527] hover:bg-[#233315] disabled:opacity-60 cursor-pointer"
          >
            {runningSmoke ? (
              <RefreshCw className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            <span>
              {runningSmoke ? "Testing APIs..." : "Run Live Smoke Test"}
            </span>
          </button>
        </div>
      </div>

      {/* Live Audio Input & Deepgram WS Status */}
      <div className="rounded-lg border border-slate-800 bg-[#0d121a] p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Mic
              className={`h-3.5 w-3.5 ${
                audioDiag.active ? "text-[#c6f527]" : "text-slate-500"
              }`}
            />
            <span className="font-semibold text-white">Audio Input:</span>
            <span className="text-slate-300">{audioDiag.modeLabel}</span>
            <span
              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                !audioDiag.active
                  ? "bg-slate-800 text-slate-400"
                  : audioDiag.signalState === "Clipping"
                    ? "bg-red-500/20 text-red-300 border border-red-500/40"
                    : audioDiag.signalState === "Speech"
                      ? "bg-[#c6f527]/20 text-[#c6f527] border border-[#c6f527]/40"
                      : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
              }`}
            >
              {audioDiag.active
                ? `${audioDiag.signalState} (${audioDiag.dbfs} dBFS)`
                : "Standby (Click Start)"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-slate-400">
              Deepgram:{" "}
              <span className="font-mono text-slate-200">
                {audioDiag.wsStatus}
              </span>
              {audioDiag.wsCloseCode !== null && (
                <span className="ml-1 text-amber-300 font-mono">
                  (code={audioDiag.wsCloseCode})
                </span>
              )}
            </span>
            {audioDiag.micError && (
              <span className="inline-flex items-center gap-1 rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-300 border border-red-500/35">
                <AlertTriangle className="h-3 w-3" />
                {audioDiag.micError}
              </span>
            )}
          </div>
        </div>

        {/* Live dBFS bar */}
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className={`h-full transition-all duration-150 ${
              audioDiag.signalState === "Clipping"
                ? "bg-red-400"
                : audioDiag.signalState === "Speech"
                  ? "bg-[#c6f527]"
                  : "bg-slate-500"
            }`}
            style={{ width: `${meterPct}%` }}
          />
        </div>
      </div>

      {/* 1-Click Live Smoke Test Results Grid */}
      {(smokeError || smokeResult) && (
        <div className="rounded-lg border border-slate-800 bg-[#0d121a] p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white">
              Live API Health Check ({getApiBaseUrl() || window.location.origin})
            </span>
            {smokeResult && (
              <span className="font-mono text-[10px] text-slate-400">
                Roundtrip {smokeResult.clientRoundtripMs ?? "--"}ms • Region:{" "}
                <span className="text-[#c6f527]">
                  {smokeResult.domain.region}
                </span>{" "}
                • Tested {new Date(smokeResult.testedAt).toLocaleTimeString()}
              </span>
            )}
          </div>

          {smokeError && (
            <div className="rounded border border-red-500/40 bg-red-500/10 p-2 text-red-300">
              {smokeError}
            </div>
          )}

          {smokeResult && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
              <div className="rounded border border-slate-800 bg-[#080c12] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-200 flex items-center gap-1">
                    <Globe className="h-3 w-3 text-[#c6f527]" /> Domain
                  </span>
                  <StatusPill
                    ok={smokeResult.domain.ok}
                    label={`${smokeResult.clientRoundtripMs ?? smokeResult.domain.totalDurationMs}ms`}
                  />
                </div>
                <div className="text-[10px] text-slate-400 font-mono">
                  region={smokeResult.domain.region} • {smokeResult.domain.runtime}
                </div>
              </div>

              <div className="rounded border border-slate-800 bg-[#080c12] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-200">Deepgram STT</span>
                  <StatusPill
                    ok={smokeResult.deepgram.ok}
                    label={
                      smokeResult.deepgram.ok
                        ? `${smokeResult.deepgram.status} • ${smokeResult.deepgram.ms}ms`
                        : `HTTP ${smokeResult.deepgram.status || "ERR"}`
                    }
                  />
                </div>
                <div className="text-[10px] text-slate-400 truncate">
                  {smokeResult.deepgram.error ||
                    smokeResult.deepgram.detail ||
                    smokeResult.deepgram.model ||
                    "nova-3"}
                </div>
              </div>

              <div className="rounded border border-slate-800 bg-[#080c12] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-200">Groq LLM</span>
                  <StatusPill
                    ok={smokeResult.groq.ok}
                    label={
                      smokeResult.groq.ok
                        ? `TTFT ${smokeResult.groq.ttftMs ?? smokeResult.groq.ms}ms`
                        : `HTTP ${smokeResult.groq.status || "ERR"}`
                    }
                  />
                </div>
                <div className="text-[10px] text-slate-400 truncate font-mono">
                  {smokeResult.groq.error ||
                    `${smokeResult.groq.model || "groq"} • total ${smokeResult.groq.totalMs ?? smokeResult.groq.ms}ms`}
                </div>
              </div>

              <div className="rounded border border-slate-800 bg-[#080c12] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-200">Gemini API</span>
                  <StatusPill
                    ok={smokeResult.gemini.ok}
                    label={
                      smokeResult.gemini.ok
                        ? `${smokeResult.gemini.status} • ${smokeResult.gemini.ms}ms`
                        : `HTTP ${smokeResult.gemini.status || "ERR"}`
                    }
                  />
                </div>
                <div
                  className="text-[10px] text-slate-400 truncate"
                  title={
                    smokeResult.gemini.error ||
                    smokeResult.gemini.detail ||
                    smokeResult.gemini.model
                  }
                >
                  {smokeResult.gemini.error ||
                    smokeResult.gemini.detail ||
                    smokeResult.gemini.model ||
                    "gemini-2.5-flash"}
                </div>
              </div>

              <div className="rounded border border-slate-800 bg-[#080c12] p-2 space-y-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-slate-200">Firestore</span>
                  <StatusPill
                    ok={smokeResult.firestore.ok}
                    label={
                      smokeResult.firestore.ok
                        ? `${smokeResult.firestore.ms}ms`
                        : `ERR`
                    }
                  />
                </div>
                <div className="text-[10px] text-slate-400 truncate">
                  {smokeResult.firestore.error ||
                    smokeResult.firestore.detail ||
                    "Connected"}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Step-by-Step Utterance & Answer Waterfall */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Cpu className="h-3.5 w-3.5 text-[#c6f527]" />
            <span className="font-semibold text-white">
              Live Utterance &amp; API Waterfall ({traces.length})
            </span>
          </div>
          {traces.length > 0 && (
            <button
              type="button"
              onClick={onClearTraces}
              className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-0.5 text-[10px] text-slate-300 hover:text-white cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>

        {traces.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 bg-[#0a0f16] p-3 text-center text-[11px] text-slate-400">
            Click <span className="text-[#c6f527] font-semibold">Start</span>{" "}
            and speak a question, or click a{" "}
            <span className="text-slate-200">Test</span> button above, to view
            exact Audio → Deepgram STT → Question Filter → Server → LLM TTFW
            timings here.
          </div>
        ) : (
          <div className="space-y-2">
            {traces.map((tr) => {
              const ttftWarning = tr.ttftMs !== null && tr.ttftMs > 500;
              return (
                <div
                  key={tr.id}
                  className="rounded-lg border border-slate-800 bg-[#0b1018] p-2.5 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-[10px] text-slate-500">
                        {tr.timestamp}
                      </span>
                      <span className="truncate font-semibold text-white max-w-[420px]">
                        {tr.cleanedTranscript || tr.rawTranscript || "(No text)"}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusPill
                        ok={tr.filterStatus === "PASSED"}
                        label={
                          tr.filterStatus === "PASSED"
                            ? "Filter PASSED"
                            : `Filter BLOCKED: ${tr.filterReason}`
                        }
                      />
                      {tr.ttftMs !== null && (
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                            ttftWarning
                              ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                              : "bg-[#c6f527]/20 text-[#c6f527] border border-[#c6f527]/40"
                          }`}
                        >
                          UI TTFW: {tr.ttftMs}ms
                        </span>
                      )}
                      {tr.totalMs !== null && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                          Total: {tr.totalMs}ms
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-1.5 text-[10px]">
                    {/* 1. Audio */}
                    <div className="rounded bg-[#070a0f] border border-slate-800/80 px-2 py-1.5">
                      <div className="text-slate-400 font-semibold">
                        1. Audio Input
                      </div>
                      <div className="text-slate-200 mt-0.5">
                        {tr.audioMode}{" "}
                        {tr.audioDbfs !== null ? `(${tr.audioDbfs} dBFS)` : ""}
                      </div>
                      {tr.audioWarning && (
                        <div className="text-amber-300">{tr.audioWarning}</div>
                      )}
                    </div>

                    {/* 2. Deepgram STT + Filter */}
                    <div className="rounded bg-[#070a0f] border border-slate-800/80 px-2 py-1.5">
                      <div className="text-slate-400 font-semibold">
                        2. Deepgram STT &amp; Filter
                      </div>
                      <div className="text-slate-200 mt-0.5 font-mono">
                        {tr.sttMode}
                        {tr.sttMs !== null ? ` • ${tr.sttMs}ms` : ""}
                        {tr.wsCloseCode !== null
                          ? ` • close=${tr.wsCloseCode}`
                          : ""}
                      </div>
                      <div
                        className="text-slate-400 truncate"
                        title={`Raw: ${tr.rawTranscript} | Reason: ${tr.filterReason}`}
                      >
                        Raw: &quot;{tr.rawTranscript}&quot; ({tr.filterReason})
                      </div>
                    </div>

                    {/* 3. Domain / Server */}
                    <div className="rounded bg-[#070a0f] border border-slate-800/80 px-2 py-1.5">
                      <div className="text-slate-400 font-semibold">
                        3. Domain / Server
                      </div>
                      <div className="text-slate-200 mt-0.5 font-mono truncate">
                        {tr.backendHost || "skipped"}
                      </div>
                      <div className="text-slate-400 font-mono">
                        region={tr.region || "--"} • gate=
                        {tr.gateMs !== null ? `${tr.gateMs}ms` : "--"} • srv=
                        {tr.serverMs !== null ? `${tr.serverMs}ms` : "--"}
                      </div>
                    </div>

                    {/* 4. LLM API */}
                    <div className="rounded bg-[#070a0f] border border-slate-800/80 px-2 py-1.5">
                      <div className="text-slate-400 font-semibold">
                        4. LLM API Stream
                      </div>
                      <div className="text-slate-200 mt-0.5 font-mono truncate">
                        {tr.llmProvider
                          ? `${tr.llmProvider}${tr.llmModel ? ` (${tr.llmModel})` : ""}`
                          : tr.status === "blocked"
                            ? "Skipped (Filtered)"
                            : "Waiting..."}
                      </div>
                      <div className="text-slate-400 font-mono truncate">
                        HTTP {tr.httpStatus ?? "--"} • srvTTFT=
                        {tr.serverTtftMs !== null
                          ? `${tr.serverTtftMs}ms`
                          : "--"}
                        {tr.errorMessage ? ` • ${tr.errorMessage}` : ""}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
