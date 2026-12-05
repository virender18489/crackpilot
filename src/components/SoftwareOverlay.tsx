import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUp,
  Camera,
  Code2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  Mic,
  Minus,
  MoreHorizontal,
  MousePointerClick,
  Play,
  Plus,
  Power,
  RefreshCw,
  ScrollText,
  Smartphone,
  Square,
  Type as TypeIcon,
  Video,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  Zap,
} from "lucide-react";
import {
  QACardItem,
  SessionTimerDisplay,
} from "./HudTelemetryWidgets";
import { LiveAudioQAEngine } from "./LiveAudioQAEngine";
import {
  PipelineDiagnosticsPanel,
  type AudioInputDiagnostics,
  type PipelineWaterfallEntry,
} from "./PipelineDiagnosticsPanel";
import { SOFTWARE_SHORTCUT_MAP } from "../constants/shortcuts";
import { SAMPLE_INTERVIEW_QUESTIONS } from "../data/crackpilotPackages";
import {
  ANSWER_STYLES,
  PROGRAMMING_LANGUAGES,
  normalizeAnswerStyle,
  normalizeProgrammingLanguage,
} from "../data/roleSkills";
import {
  DEFAULT_PRODUCTION_API_URL,
  apiUrl,
  getApiBaseUrl,
  hasConfiguredBackend,
  isDesktopApp,
  setApiBaseUrl,
} from "../lib/api";
import { getBundledAppVersion } from "../lib/appRelease";
import {
  cleanHumanResponse,
  createQuestionHeaderStreamParser,
} from "../lib/humanStyle";
import {
  extractCleanInterviewQuestion,
  sanitizePhoneticQuestion,
} from "../lib/phoneticCleaner";
import {
  clearActiveProblemContextClient,
  clearOverlayAuthStorage,
  fetchTokenQuota,
  getLocalKnowledgeEntries,
  getUseSavedAnswersSetting,
  loadKnowledgeEntries,
  probeBackendHealth,
  resetBackendHealthCache,
  saveSessionRecord,
  saveTargetProfile,
  setUseSavedAnswersSetting,
  startLiveSession,
  stopLiveSession,
  subscribeLocalSync,
  syncTokenElapsedSeconds,
  verifySessionToken,
} from "../lib/clientStore";
import { PROMPT_VERSION } from "../../shared/answerPrompt";
import {
  DEEPGRAM_KEEPALIVE_INTERVAL_MS,
  MAX_UTTERANCE_DISPATCH_MS,
  MIN_AUTO_SEND_WORDS,
  MicrophoneNoiseGate,
  TranscriptAccumulator,
  computeRmsAndDb,
  countMeaningfulWords,
  downmixToMonoFloat32,
  downsampleFloat32ToInt16,
  getTurnSilenceWaitMs,
  mergeTranscriptSegments,
} from "../lib/transcriptionPipeline";
import {
  evaluateQuestionGate,
  isBackgroundNoiseFiller,
} from "../lib/questionFilter";
import { encodePcm16WavBlob } from "../lib/wavEncoder";
import type {
  AccountQuotaSnapshot,
  ActiveProblemContext,
  AnswerLanguage,
  AnswerStyle,
  DsaTeleprompterData,
  InterviewSessionRecord,
  KnowledgeEntry,
  ProgrammingLanguage,
  QAItem,
  SessionTokenState,
  SessionTranscriptTurn,
  TargetProfile,
} from "../types";

interface SoftwareOverlayProps {
  tokenState: SessionTokenState | null;
  profile: TargetProfile;
  onTokenChange: (token: SessionTokenState | null) => void;
  onProfileChange: (profile: TargetProfile) => void;
  onGoDashboard: () => void;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [altIndex: number]: { transcript: string };
    };
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const DEFAULT_OVERLAY_BG = "bg-[#1a2c44]/88";

function formatNow(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function SoftwareOverlay({
  tokenState: _externalTokenState,
  profile,
  onTokenChange,
  onProfileChange,
  onGoDashboard,
}: SoftwareOverlayProps) {
  // STRICT MANDATORY AUTH GATE: Always boot unauthenticated (no auto-login from localStorage/sessionStorage)
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [activeSessionToken, setActiveSessionToken] =
    useState<SessionTokenState | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [verifyingToken, setVerifyingToken] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Settings & font drawers
  const [showContextPanel, setShowContextPanel] = useState(false);
  const [showLiveQaBench, setShowLiveQaBench] = useState(false);
  const [showDiagnosticsPanel, setShowDiagnosticsPanel] = useState(false);
  const [showFontPopover, setShowFontPopover] = useState(false);
  const [backendUrlInput, setBackendUrlInput] = useState(() => getApiBaseUrl());
  const [backendSaveNotice, setBackendSaveNotice] = useState<string | null>(null);

  // Resizable HUD window width (drag left/right edges or adjust slider)
  const [hudWidthPx, setHudWidthPx] = useState<number>(1060);
  const [isResizing, setIsResizing] = useState(false);

  // Overlay HUD controls — Scroll defaults to OFF so user can always scroll freely through all answers
  const [autoScroll, setAutoScroll] = useState(false);
  const [videoDurationSec, setVideoDurationSec] = useState<number>(4);
  const [glitchDurationSec, setGlitchDurationSec] = useState<number>(4);
  const [isHidden, setIsHidden] = useState(false);
  const [isCompact, setIsCompact] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [isBehindMode, setIsBehindMode] = useState(false);
  const [fontSizePx, setFontSizePx] = useState<number>(15);

  // Master Start / Stop session gate — ALWAYS starts false so timer never auto-counts down on launch
  const [isSessionRunning, setIsSessionRunning] = useState(false);
  const isEngineRunning = isSessionRunning;
  const setIsEngineRunning = setIsSessionRunning;

  // Live session connection, glitch, video scan & audio states
  const [isConnected, setIsConnected] = useState(true);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [glitchCountdown, setGlitchCountdown] = useState<number>(0);
  const [videoScanCountdown, setVideoScanCountdown] = useState<number>(0);

  const [isListening, setIsListening] = useState(false);
  const [listenMode, setListenMode] = useState<"mic" | "tab" | null>(null);
  const [audioInputs, setAudioInputs] = useState<
    Array<{ deviceId: string; label: string }>
  >([]);
  const [selectedAudioInput, setSelectedAudioInput] = useState<string>("call-both");
  const [audioLevelPct, setAudioLevelPct] = useState<number>(0);
  const [audioSilenceWarning, setAudioSilenceWarning] = useState<string | null>(null);
  const [hasSharedScreen, setHasSharedScreen] = useState(false);
  const [monitorAudio, setMonitorAudio] = useState(false);

  // Session counters & live Admin quota state (1s ticks isolated inside SessionTimerDisplay)
  const [timerBaseSeconds, setTimerBaseSeconds] = useState(240 * 60);
  const [timerSyncVersion, setTimerSyncVersion] = useState(0);
  const [promptsUsed, setPromptsUsed] = useState(0);
  const [maxPrompts, setMaxPrompts] = useState(100);
  const [capturesUsed, setCapturesUsed] = useState(0);
  const [captureLimit, setCaptureLimit] = useState(100);
  const [quotaBlockedReason, setQuotaBlockedReason] = useState<string | null>(
    null
  );
  const overlayDisplayVersion = getBundledAppVersion();
  const [demoRefillCountdownSec, setDemoRefillCountdownSec] = useState<number>(0);
  const [freeTrialRefillCountdownSec, setFreeTrialRefillCountdownSec] =
    useState<number>(0);

  const [questionInput, setQuestionInput] = useState("");
  const [activeProblemContext, setActiveProblemContext] =
    useState<ActiveProblemContext | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [serverDiag, setServerDiag] = useState<{
    checked: boolean;
    reachable: boolean;
    groq: boolean;
    deepgram: boolean;
    llmReady: boolean;
    sttReady: boolean;
    error: string | null;
  }>({
    checked: false,
    reachable: false,
    groq: false,
    deepgram: false,
    llmReady: false,
    sttReady: false,
    error: null,
  });
  const [micDiagError, setMicDiagError] = useState<string | null>(null);
  const [liveApiError, setLiveApiError] = useState<string | null>(null);
  const [hasBufferedSpeech, setHasBufferedSpeech] = useState<boolean>(false);
  const [audioDiag, setAudioDiag] = useState<AudioInputDiagnostics>({
    active: false,
    modeLabel: "Standby",
    dbfs: -60,
    rms: 0,
    signalState: "Standby",
    wsStatus: "Idle",
    wsCloseCode: null,
    micError: null,
  });
  const [pipelineTraces, setPipelineTraces] = useState<PipelineWaterfallEntry[]>(
    []
  );

  const [qaList, setQaList] = useState<QAItem[]>([
    {
      id: "system-init",
      timestamp: formatNow(),
      question: "Session Ready (Standby)",
      answer:
        "Timer is paused. Click Start below to begin listening and start your session timer, or type any question in the box below and click Send.",
      engine: "Standby",
      isStreaming: false,
    },
  ]);

  // Refs
  const feedRef = useRef<HTMLDivElement | null>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenStreamRef = useRef<MediaStream | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const extraAudioStreamsRef = useRef<MediaStream[]>([]);
  const pcmProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const preRollPcmRef = useRef<Float32Array[]>([]);
  const speechPcmRef = useRef<Float32Array[]>([]);
  const flushPcmUtteranceRef = useRef<
    ((opts?: { isFinalFlush?: boolean; fastMode?: boolean }) => void) | null
  >(null);
  const chunkTimerRef = useRef<number | null>(null);
  const pauseTriggerTimerRef = useRef<number | null>(null);
  const maxUtteranceTimerRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const monitorGainRef = useRef<GainNode | null>(null);
  const sseRef = useRef<EventSource | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeControllersRef = useRef<Set<AbortController>>(new Set());
  const clientSessionIdRef = useRef<string>(
    `sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  );
  const glitchTimerRef = useRef<number | null>(null);
  const videoScanTimerRef = useRef<number | null>(null);
  const videoFrameIntervalRef = useRef<number | null>(null);
  const capturedVideoFramesRef = useRef<string[]>([]);

  const [showJumpToTop, setShowJumpToTop] = useState(false);
  const [hasUnseenLatest, setHasUnseenLatest] = useState(false);
  const isAtTopRef = useRef<boolean>(true);

  const isEngineRunningRef = useRef(false);
  const isListeningRef = useRef(false);
  const isConnectedRef = useRef(true);
  const glitchActiveRef = useRef(false);
  const profileRef = useRef(profile);
  const qaListRef = useRef(qaList);
  const videoDurationRef = useRef(videoDurationSec);
  const glitchDurationRef = useRef(glitchDurationSec);
  const sessionActiveRef = useRef(false);
  const tokenStateRef = useRef<SessionTokenState | null>(null);
  const quotaBlockedReasonRef = useRef<string | null>(quotaBlockedReason);
  const activeProblemContextRef = useRef<ActiveProblemContext | null>(
    activeProblemContext
  );
  const [useSavedAnswers, setUseSavedAnswers] = useState<boolean>(() =>
    getUseSavedAnswersSetting()
  );
  const useSavedAnswersRef = useRef<boolean>(useSavedAnswers);
  const handleToggleUseSavedAnswers = useCallback((enabled: boolean) => {
    setUseSavedAnswers(enabled);
    useSavedAnswersRef.current = enabled;
    setUseSavedAnswersSetting(enabled);
  }, []);
  const knowledgeEntriesRef = useRef<KnowledgeEntry[]>(
    getLocalKnowledgeEntries()
  );
  const selectedAudioInputRef = useRef<string>(selectedAudioInput);
  const speechActiveRef = useRef<boolean>(false);
  const lastSpeechAtRef = useRef<number>(0);
  const chunkStartedAtRef = useRef<number>(0);
  const speechSessionStartedAtRef = useRef<number>(0);
  const committedTextRef = useRef<string[]>([]);
  const transcriptAccRef = useRef<TranscriptAccumulator>(
    new TranscriptAccumulator()
  );
  const currentUtteranceBufferRef = useRef<string>("");
  const liveTranscriptRef = useRef<string>("");
  const interimTextRef = useRef<string>("");
  const liveQaCardIdRef = useRef<string | null>(null);
  const dgWsRef = useRef<WebSocket | null>(null);
  const dgWsActiveRef = useRef<boolean>(false);
  const dgWsConnectingRef = useRef<boolean>(false);
  const dgKeepAliveRef = useRef<number | null>(null);
  const dgReconnectTimerRef = useRef<number | null>(null);
  const dgPendingPcmQueueRef = useRef<ArrayBuffer[]>([]);
  const dgAudioFramesSentRef = useRef<number>(0);
  const audioCapturedFramesRef = useRef<number>(0);
  const audioZeroFrameWatchdogRef = useRef<number | null>(null);
  const lastAudioLevelUiAtRef = useRef<number>(0);
  const prefetchedDgConfigRef = useRef<{
    fetchedAt: number;
    cfg: {
      ok?: boolean;
      mode?: "bearer" | "proxy" | "fallback";
      token?: string;
      wsUrl?: string;
      fallbackWsUrl?: string;
      wsPath?: string;
    };
  } | null>(null);
  const chunkSeqRef = useRef<number>(0);
  const orderedChunkTextsRef = useRef<Map<number, string>>(new Map());
  const inFlightChunksRef = useRef<number>(0);
  const pendingFinalizeRef = useRef<{
    fastMode: boolean;
    forceFinalize?: boolean;
    manualForce?: boolean;
  } | null>(null);
  const incompleteWaitExtendedRef = useRef<boolean>(false);
  const noiseGateRef = useRef<MicrophoneNoiseGate>(new MicrophoneNoiseGate());
  const activeQuestionEpochRef = useRef<number>(0);
  const recognitionWorkingRef = useRef<boolean>(false);
  const lastAskedRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const unsyncedSecondsRef = useRef<number>(0);
  const activeSessionRecordRef = useRef<InterviewSessionRecord | null>(null);
  const sessionSegmentStartedAtRef = useRef<number>(0);
  const sessionAccumulatedSecRef = useRef<number>(0);
  const lastTurnAnsweredAtRef = useRef<number>(0);

  // Live Pipeline & Latency Inspector refs
  const showDiagnosticsPanelRef = useRef<boolean>(false);
  const lastAudioDiagPushAtRef = useRef<number>(0);
  const audioDiagRef = useRef<AudioInputDiagnostics>({
    active: false,
    modeLabel: "Standby",
    dbfs: -60,
    rms: 0,
    signalState: "Standby",
    wsStatus: "Idle",
    wsCloseCode: null,
    micError: null,
  });
  const dgUtteranceStartedAtRef = useRef<number>(0);
  const speechEndedAtPerfRef = useRef<number | null>(null);
  const lastWarmPingAtRef = useRef<number>(0);
  const lastSttDiagRef = useRef<{
    mode: string;
    sttMs: number | null;
    rawTranscript: string;
    wsStatus: string;
    wsCloseCode: number | null;
  }>({
    mode: "Typed",
    sttMs: null,
    rawTranscript: "",
    wsStatus: "Idle",
    wsCloseCode: null,
  });
  const pendingTraceSeedRef = useRef<Partial<PipelineWaterfallEntry> | null>(
    null
  );

  useEffect(() => {
    showDiagnosticsPanelRef.current = showDiagnosticsPanel;
  }, [showDiagnosticsPanel]);

  useEffect(() => {
    audioDiagRef.current = { ...audioDiagRef.current, micError: micDiagError };
    setAudioDiag((prev) => ({ ...prev, micError: micDiagError }));
  }, [micDiagError]);

  const pushPipelineTrace = useCallback((entry: PipelineWaterfallEntry) => {
    setPipelineTraces((prev) => [entry, ...prev].slice(0, 15));
  }, []);

  const updatePipelineTrace = useCallback(
    (id: string, patch: Partial<PipelineWaterfallEntry>) => {
      setPipelineTraces((prev) =>
        prev.map((item) => (item.id === id ? { ...item, ...patch } : item))
      );
    },
    []
  );

  const ensureActiveSessionRecord = useCallback((): InterviewSessionRecord => {
    if (activeSessionRecordRef.current) {
      return activeSessionRecordRef.current;
    }
    const nowIso = new Date().toISOString();
    const record: InterviewSessionRecord = {
      id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      startedAt: nowIso,
      endedAt: nowIso,
      durationSeconds: 0,
      role: profileRef.current.role || "Technical Interview",
      experience: profileRef.current.experience || "",
      tokenKey: tokenStateRef.current?.token || "",
      userEmail: tokenStateRef.current?.quota?.email || "",
      status: "active",
      turns: [],
    };
    activeSessionRecordRef.current = record;
    sessionAccumulatedSecRef.current = 0;
    return record;
  }, []);

  const persistActiveSessionRecord = useCallback(
    (opts?: {
      forcePersist?: boolean;
      status?: "active" | "completed";
      resetAfter?: boolean;
    }) => {
      const rec = activeSessionRecordRef.current;
      if (!rec) return;
      if (!opts?.forcePersist && rec.turns.length === 0) return;

      const nowMs = Date.now();
      const startedMs = Date.parse(rec.startedAt) || nowMs;
      const segmentSec =
        sessionSegmentStartedAtRef.current > 0
          ? Math.max(0, Math.round((nowMs - sessionSegmentStartedAtRef.current) / 1000))
          : 0;
      const totalRunSec = sessionAccumulatedSecRef.current + segmentSec;
      const nextStatus: "active" | "completed" = opts?.status || rec.status || "active";

      if (nextStatus === "completed") {
        sessionAccumulatedSecRef.current = totalRunSec;
        sessionSegmentStartedAtRef.current = 0;
      } else if (sessionSegmentStartedAtRef.current > 0) {
        sessionAccumulatedSecRef.current = totalRunSec;
        sessionSegmentStartedAtRef.current = nowMs;
      }

      const wallElapsedSec = Math.max(0, Math.round((nowMs - startedMs) / 1000));
      const computedDuration =
        nextStatus === "completed"
          ? Math.max(1, totalRunSec || wallElapsedSec)
          : Math.max(totalRunSec, rec.durationSeconds || 0);

      const updated: InterviewSessionRecord = {
        ...rec,
        role: profileRef.current.role || rec.role || "Technical Interview",
        experience: profileRef.current.experience || rec.experience || "",
        tokenKey: tokenStateRef.current?.token || rec.tokenKey || "",
        userEmail: tokenStateRef.current?.quota?.email || rec.userEmail || "",
        status: nextStatus,
        endedAt: new Date(nowMs).toISOString(),
        durationSeconds: computedDuration,
        turns: [...rec.turns],
      };
      activeSessionRecordRef.current = updated;
      void saveSessionRecord(updated);

      if (opts?.resetAfter) {
        activeSessionRecordRef.current = null;
        sessionSegmentStartedAtRef.current = 0;
        sessionAccumulatedSecRef.current = 0;
      }
    },
    []
  );

  profileRef.current = profile;
  qaListRef.current = qaList;
  isEngineRunningRef.current = isEngineRunning;
  isConnectedRef.current = isConnected;
  glitchActiveRef.current = glitchCountdown > 0;
  videoDurationRef.current = videoDurationSec;
  glitchDurationRef.current = glitchDurationSec;
  sessionActiveRef.current = Boolean(isAuthenticated && activeSessionToken);
  tokenStateRef.current = isAuthenticated ? activeSessionToken : null;
  quotaBlockedReasonRef.current = quotaBlockedReason;
  activeProblemContextRef.current = activeProblemContext;
  selectedAudioInputRef.current = selectedAudioInput;

  // Mount-only auth wipe: never re-run on parent callback identity changes
  const onTokenChangeRef = useRef(onTokenChange);
  onTokenChangeRef.current = onTokenChange;
  useEffect(() => {
    clearOverlayAuthStorage();
    setIsAuthenticated(false);
    setActiveSessionToken(null);
    onTokenChangeRef.current(null);
  }, []);

  const normalizeTestingQuota = useCallback(
    (quota: AccountQuotaSnapshot): AccountQuotaSnapshot => {
      if (quota.isAgentDemo) return quota;
      const promptLimit =
        typeof quota.promptLimit === "number" && Number.isFinite(quota.promptLimit) && quota.promptLimit >= 0
          ? Math.floor(quota.promptLimit)
          : 100;
      const captureLimit =
        typeof quota.captureLimit === "number" && Number.isFinite(quota.captureLimit) && quota.captureLimit >= 0
          ? Math.floor(quota.captureLimit)
          : 100;
      const staleFiveBlock =
        Boolean(quota.blockedReason) &&
        quota.remainingSeconds > 0 &&
        quota.promptsUsed < promptLimit &&
        quota.capturesUsed < captureLimit &&
        (/prompt limit/i.test(quota.blockedReason || "") ||
          /capture limit/i.test(quota.blockedReason || "") ||
          /Free 5-Min Demo Complete/i.test(quota.blockedReason || ""));
      return {
        ...quota,
        promptLimit,
        captureLimit,
        ...(staleFiveBlock
          ? {
              blockedReason: null,
              nextRefillAt: null,
              nextRefillRemainingSeconds: 0,
            }
          : {}),
      };
    },
    []
  );

  const applyQuotaSnapshot = useCallback(
    (rawQuota: AccountQuotaSnapshot) => {
      const quota = normalizeTestingQuota(rawQuota);
      setTimerBaseSeconds(quota.remainingSeconds);
      setTimerSyncVersion((v) => v + 1);
      setPromptsUsed(quota.promptsUsed);
      setMaxPrompts(quota.promptLimit);
      setCapturesUsed(quota.capturesUsed);
      setCaptureLimit(quota.captureLimit);
      setQuotaBlockedReason(quota.blockedReason);
      quotaBlockedReasonRef.current = quota.blockedReason;
      if (quota.isAgentDemo) {
        setDemoRefillCountdownSec(
          Math.max(0, Number(quota.questionRefillRemainingSeconds || 0))
        );
        setFreeTrialRefillCountdownSec(0);
      } else {
        setDemoRefillCountdownSec(0);
        const isFreeTrial =
          quota.planTier === "free_trial" ||
          (!quota.planTier && quota.paymentStatus !== "Paid");
        if (isFreeTrial && typeof quota.nextRefillAt === "number") {
          const left = Math.max(
            0,
            Math.ceil((quota.nextRefillAt - Date.now()) / 1000)
          );
          setFreeTrialRefillCountdownSec(left);
          if (left > 0) {
            isEngineRunningRef.current = false;
            setIsEngineRunning(false);
          }
        } else if (
          isFreeTrial &&
          typeof quota.nextRefillRemainingSeconds === "number" &&
          quota.nextRefillRemainingSeconds > 0
        ) {
          setFreeTrialRefillCountdownSec(
            Math.max(0, Math.ceil(quota.nextRefillRemainingSeconds))
          );
          isEngineRunningRef.current = false;
          setIsEngineRunning(false);
        } else {
          setFreeTrialRefillCountdownSec(0);
        }
      }
      const curTok = tokenStateRef.current;
      if (
        curTok &&
        (!curTok.quota ||
          curTok.quota.remainingSeconds !== quota.remainingSeconds ||
          curTok.quota.capturesUsed !== quota.capturesUsed ||
          curTok.quota.promptsUsed !== quota.promptsUsed ||
          curTok.quota.status !== quota.status ||
          curTok.quota.nextRefillAt !== quota.nextRefillAt ||
          curTok.quota.planTier !== quota.planTier)
      ) {
        const updatedTok = { ...curTok, quota };
        setActiveSessionToken(updatedTok);
        onTokenChange(updatedTok);
      }
    },
    [onTokenChange]
  );

  // Live 1-second countdown for Agent 15-Min Demo 16-question 60s auto-refill
  useEffect(() => {
    if (demoRefillCountdownSec <= 0) return;
    const id = window.setInterval(() => {
      setDemoRefillCountdownSec((prev) => {
        if (prev <= 1) {
          setPromptsUsed(0);
          const tok = tokenStateRef.current?.token;
          if (tok) {
            void fetchTokenQuota(tok).then((res) => {
              if (res.ok) applyQuotaSnapshot(res.quota);
            });
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [demoRefillCountdownSec, applyQuotaSnapshot]);

  // Live 1-second countdown for Free Trial 15-minute auto-refill (auto-unlocks 05:00 / 0/5 / 0/5 at 00:00)
  useEffect(() => {
    if (freeTrialRefillCountdownSec <= 0) return;
    const id = window.setInterval(() => {
      setFreeTrialRefillCountdownSec((prev) => {
        if (prev <= 1) {
          const tok = tokenStateRef.current?.token;
          if (tok) {
            void fetchTokenQuota(tok).then((res) => {
              if (res.ok) {
                applyQuotaSnapshot(res.quota);
              } else {
                const base = tokenStateRef.current?.quota;
                if (base) {
                  applyQuotaSnapshot({
                    ...base,
                    remainingSeconds: 300,
                    remainingMinutes: 5,
                    capturesUsed: 0,
                    captureLimit: 100,
                    promptsUsed: 0,
                    promptLimit: 100,
                    nextRefillAt: null,
                    nextRefillRemainingSeconds: 0,
                    blockedReason: null,
                  });
                }
              }
            });
          } else {
            setQuotaBlockedReason(null);
            setTimerBaseSeconds(300);
            setTimerSyncVersion((v) => v + 1);
            setCapturesUsed(0);
            setPromptsUsed(0);
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [freeTrialRefillCountdownSec, applyQuotaSnapshot]);

  useEffect(() => {
    if (isAuthenticated && activeSessionToken?.quota) {
      const q = normalizeTestingQuota(activeSessionToken.quota);
      setTimerBaseSeconds(q.remainingSeconds);
      setTimerSyncVersion((v) => v + 1);
      setPromptsUsed(q.promptsUsed);
      setMaxPrompts(q.promptLimit);
      setCapturesUsed(q.capturesUsed);
      setCaptureLimit(q.captureLimit);
      setQuotaBlockedReason(q.blockedReason);
      quotaBlockedReasonRef.current = q.blockedReason;
      setDemoRefillCountdownSec(
        q.isAgentDemo
          ? Math.max(0, Number(q.questionRefillRemainingSeconds || 0))
          : 0
      );
      const isFreeTrial =
        !q.isAgentDemo &&
        (q.planTier === "free_trial" ||
          (!q.planTier && q.paymentStatus !== "Paid"));
      if (isFreeTrial && typeof q.nextRefillAt === "number") {
        setFreeTrialRefillCountdownSec(
          Math.max(0, Math.ceil((q.nextRefillAt - Date.now()) / 1000))
        );
      } else if (isFreeTrial && q.nextRefillRemainingSeconds) {
        setFreeTrialRefillCountdownSec(
          Math.max(0, Math.ceil(q.nextRefillRemainingSeconds))
        );
      } else {
        setFreeTrialRefillCountdownSec(0);
      }
    }
  }, [isAuthenticated, activeSessionToken?.quota]);

  // Enumerate available microphone input devices for the Audio Input Selector
  const refreshAudioInputDevices = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    ) {
      return;
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices
        .filter((d) => d.kind === "audioinput")
        .map((d, idx) => ({
          deviceId: d.deviceId || `mic-${idx}`,
          label: d.label?.trim() || `Microphone ${idx + 1}`,
        }))
        .filter(
          (d, idx, arr) =>
            d.deviceId !== "default" &&
            d.deviceId !== "communications" &&
            arr.findIndex((x) => x.deviceId === d.deviceId) === idx
        );
      setAudioInputs(mics);
    } catch {
      // Ignore enumerateDevices errors in restricted contexts
    }
  }, []);

  useEffect(() => {
    void refreshAudioInputDevices();
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.addEventListener
    ) {
      return;
    }
    const onChange = () => void refreshAudioInputDevices();
    navigator.mediaDevices.addEventListener("devicechange", onChange);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", onChange);
    };
  }, [refreshAudioInputDevices]);

  const desktopMode = isDesktopApp();
  const serverDisplayUrl =
    getApiBaseUrl() ||
    (typeof window !== "undefined" &&
    (window.location.protocol === "http:" ||
      window.location.protocol === "https:")
      ? window.location.origin
      : DEFAULT_PRODUCTION_API_URL);

  const isSessionLive = Boolean(isAuthenticated && activeSessionToken);

  // Verify token submitted by user and jump directly into the main workspace (timer PAUSED, audio Standby)
  const handleVerifyToken = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const trimmedToken = tokenInput.trim();
    if (!trimmedToken) {
      setAuthError(
        "Please enter your Session Token Key from Dashboard → Overview."
      );
      return;
    }

    setVerifyingToken(true);
    try {
      const data = await verifySessionToken(trimmedToken);
      const verifiedToken: SessionTokenState = {
        ...data.token,
        authenticated: true,
        sessionActive: true,
      };

      // Always land directly on the main workspace with timer PAUSED & audio in Standby (Monitor: OFF)
      isEngineRunningRef.current = false;
      setIsEngineRunning(false);
      setMonitorAudio(false);
      setIsListening(false);
      setIsConnected(true);
      if (verifiedToken.quota) {
        const normalizedQuota = normalizeTestingQuota(verifiedToken.quota);
        verifiedToken.quota = normalizedQuota;
        setQuotaBlockedReason(normalizedQuota.blockedReason ?? null);
        quotaBlockedReasonRef.current = normalizedQuota.blockedReason ?? null;
        setTimerBaseSeconds(normalizedQuota.remainingSeconds);
        setTimerSyncVersion((v) => v + 1);
        setPromptsUsed(normalizedQuota.promptsUsed);
        setMaxPrompts(normalizedQuota.promptLimit);
        setCapturesUsed(normalizedQuota.capturesUsed);
        setCaptureLimit(normalizedQuota.captureLimit);
      } else {
        setQuotaBlockedReason(null);
      }

      setActiveSessionToken(verifiedToken);
      setIsAuthenticated(true);
      onTokenChange(verifiedToken);
      if (data.profile) {
        onProfileChange(data.profile);
      }

      // Sync session-ready status AND pre-warm /api/incoming-question (Groq TLS + Firebase OAuth2) silently
      void fetch(apiUrl("/api/incoming-question"), {
        method: "GET",
        cache: "no-store",
      }).catch(() => {});
      void startLiveSession().catch(() => {});
    } catch (err) {
      console.error("[Crackpilot Overlay] Token authentication failed:", err);
      setIsAuthenticated(false);
      setActiveSessionToken(null);
      setAuthError(
        err instanceof Error
          ? err.message
          : "Invalid, expired, or blocked session token."
      );
    } finally {
      setVerifyingToken(false);
    }
  };

  const flushElapsedSeconds = useCallback(() => {
    const currentTok = tokenStateRef.current?.token;
    const elapsed = unsyncedSecondsRef.current;
    if (!currentTok || elapsed <= 0) return;
    unsyncedSecondsRef.current = 0;
    void syncTokenElapsedSeconds(currentTok, elapsed).then((res) => {
      if (res.ok) {
        applyQuotaSnapshot(res.quota);
      }
    });
  }, [applyQuotaSnapshot]);

  const pauseSessionAndTimerRef = useRef<(reason?: string) => void>(() => {});
  const disconnectSessionRef = useRef<() => void>(() => {});

  const handleMinimizeWindow = () => {
    // Minimizing ALWAYS pauses the active session and stops the timer immediately
    pauseSessionAndTimerRef.current(
      "Minimized — session and timer paused. Click Start to resume."
    );

    const bridge = window.crackpilotDesktop;
    if (bridge?.isElectron) {
      console.log("[Crackpilot Overlay] Minimize button clicked -> timer paused + IPC crackpilot:minimize");
      void bridge
        .minimizeWindow()
        .catch((err) => {
          console.error("[Crackpilot Overlay] Async minimizeWindow IPC failed, trying sync fallback:", err);
          if (bridge.minimizeWindowSync) {
            bridge.minimizeWindowSync();
          }
        });
      return;
    }

    if (desktopMode) {
      console.error(
        "[Crackpilot Overlay] Desktop mode detected but window.crackpilotDesktop preload bridge is missing! Check electron/main.cjs preload path."
      );
      setIsHidden(true);
      return;
    }

    setIsCompact((c) => !c);
  };

  const handleToggleMaximize = () => {
    setIsCompact(false);
    const bridge = window.crackpilotDesktop;
    if (bridge?.isElectron) {
      console.log("[Crackpilot Overlay] Maximize button clicked -> IPC crackpilot:toggle-maximize");
      void bridge
        .toggleMaximize()
        .then((max) => setIsMaximized(Boolean(max)))
        .catch((err) => {
          console.error("[Crackpilot Overlay] toggleMaximize IPC failed:", err);
        });
      return;
    }
    setIsMaximized((m) => !m);
  };

  const handleCloseAndDisconnect = () => {
    // Clicking the Cross (×) icon ALWAYS disconnects the session cleanly
    disconnectSessionRef.current();
    const bridge = window.crackpilotDesktop;
    if (bridge?.isElectron && bridge.closeWindow) {
      console.log("[Crackpilot Overlay] Cross (×) clicked -> session disconnected + IPC crackpilot:close");
      window.setTimeout(() => {
        void bridge.closeWindow?.().catch((err) => {
          console.error("[Crackpilot Overlay] closeWindow IPC failed:", err);
        });
      }, 120);
      return;
    }
  };

  // Document Picture-in-Picture Always-On-Top Float Across Browser Tabs
  const handlePopOutFloatingWindow = async () => {
    const docPip = (
      window as unknown as {
        documentPictureInPicture?: {
          requestWindow: (opts: {
            width: number;
            height: number;
          }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;

    if (!docPip) {
      return;
    }

    try {
      const pipWin = await docPip.requestWindow({
        width: Math.min(1000, hudWidthPx),
        height: 660,
      });
      pipWin.document.title = "Crackpilot";
      pipWin.document.body.style.margin = "0";
      pipWin.document.body.style.background = "#070b14";
      pipWin.document.body.style.overflow = "hidden";
      const iframe = pipWin.document.createElement("iframe");
      iframe.src = `${window.location.origin}/?mode=software`;
      iframe.style.width = "100vw";
      iframe.style.height = "100vh";
      iframe.style.border = "none";
      iframe.allow = "microphone; display-capture; clipboard-write";
      pipWin.document.body.appendChild(iframe);
    } catch {
      // Ignore PiP cancellation
    }
  };

  // Horizontal drag-to-resize HUD width from left or right edge
  const startWidthResize = (side: "left" | "right", startClientX: number) => {
    setIsMaximized(false);
    setIsResizing(true);
    const initialWidth = hudWidthPx;

    const onMouseMove = (ev: MouseEvent) => {
      const delta =
        side === "right"
          ? (ev.clientX - startClientX) * 2
          : (startClientX - ev.clientX) * 2;
      const maxAllowed = Math.max(520, window.innerWidth - 20);
      const next = Math.min(maxAllowed, Math.max(480, initialWidth + delta));
      setHudWidthPx(Math.round(next));
    };

    const onMouseUp = () => {
      setIsResizing(false);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  // Hydrate exact remaining balance & Knowledge Engine entries from backend on session launch without starting countdown
  useEffect(() => {
    if (!isSessionLive || !activeSessionToken?.token) return;
    void fetchTokenQuota(activeSessionToken.token).then((res) => {
      if (res.ok) {
        applyQuotaSnapshot(res.quota);
      }
    });
    void loadKnowledgeEntries(activeSessionToken.token).then((list) => {
      knowledgeEntriesRef.current = list;
    });
  }, [isSessionLive, activeSessionToken?.token, applyQuotaSnapshot]);

  // Real-time Server & AI Key Diagnostics + Cold-Start Pre-Warm (/api/health + /api/incoming-question)
  const checkServerDiagnostics = useCallback(async () => {
    try {
      void fetch(apiUrl("/api/incoming-question"), {
        method: "GET",
        cache: "no-store",
      }).catch(() => {});
      const resp = await fetch(apiUrl("/api/health"), {
        method: "GET",
        cache: "no-store",
      });
      const ct = (resp.headers.get("content-type") || "").toLowerCase();
      if (!resp.ok || !ct.includes("application/json")) {
        setServerDiag({
          checked: true,
          reachable: false,
          groq: false,
          deepgram: false,
          llmReady: false,
          sttReady: false,
          error: `Server unreachable (${resp.status})`,
        });
        return;
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        engines?: {
          groq?: boolean;
          deepgram?: boolean;
          llmReady?: boolean;
          sttReady?: boolean;
        };
      };
      const eng = data.engines;
      const llmReady = Boolean(eng?.llmReady ?? true);
      const sttReady = Boolean(eng?.sttReady ?? true);
      let diagErr: string | null = null;
      if (eng && !llmReady && !sttReady) {
        diagErr = "Missing GROQ_API_KEY & DEEPGRAM_API_KEY";
      } else if (eng && !llmReady) {
        diagErr = "Missing GROQ_API_KEY on Server";
      } else if (eng && !sttReady) {
        diagErr = "Missing DEEPGRAM_API_KEY on Server";
      }
      setServerDiag({
        checked: true,
        reachable: Boolean(data.ok),
        groq: Boolean(eng?.groq),
        deepgram: Boolean(eng?.deepgram),
        llmReady,
        sttReady,
        error: diagErr,
      });
    } catch {
      setServerDiag({
        checked: true,
        reachable: false,
        groq: false,
        deepgram: false,
        llmReady: false,
        sttReady: false,
        error: "Server Unreachable — check internet / Server URL",
      });
    }
  }, []);

  useEffect(() => {
    if (!isSessionLive) return;
    void checkServerDiagnostics();
    if (!hasConfiguredBackend()) return;

    // Non-blocking warmup + 25s keep-alive heartbeat for /api/incoming-question
    // (keeps HTTP keep-alive, Groq TLS & model cache hot for consistent 200ms-230ms TTFT)
    const warmAnswerEndpoint = () => {
      void fetch(apiUrl("/api/incoming-question"), {
        method: "GET",
        cache: "no-store",
        keepalive: true,
      }).catch(() => {});
    };
    warmAnswerEndpoint();
    const keepAliveTimer = window.setInterval(warmAnswerEndpoint, 25_000);

    void fetch(apiUrl("/api/deepgram-token"), {
      method: "GET",
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok) return;
        const cfg = (await res.json()) as {
          ok?: boolean;
          mode?: "bearer" | "proxy" | "fallback";
          token?: string;
          wsUrl?: string;
          fallbackWsUrl?: string;
          wsPath?: string;
        };
        if (cfg.ok && cfg.mode !== "fallback") {
          prefetchedDgConfigRef.current = { fetchedAt: Date.now(), cfg };
        }
      })
      .catch(() => {});

    return () => {
      window.clearInterval(keepAliveTimer);
    };
  }, [isSessionLive, checkServerDiagnostics]);

  // Called only when isolated SessionTimerDisplay hits 00:00
  const handleTimeExhausted = useCallback(() => {
    const curTok = tokenStateRef.current;
    const hasPromptCredits = maxPrompts > 0 && promptsUsed < maxPrompts;
    const hasCaptureCredits = captureLimit > 0 && capturesUsed < captureLimit;

    if (curTok?.token) {
      const elapsedToFlush = Math.max(1, unsyncedSecondsRef.current);
      unsyncedSecondsRef.current = 0;
      void syncTokenElapsedSeconds(curTok.token, elapsedToFlush).then((res) => {
        if (res.ok) {
          applyQuotaSnapshot(res.quota);
        }
      });
    }

    // If the user still has question prompts or screenshot credits (e.g. 0-minute credit-only plan),
    // keep the engine running instead of blocking them at 00:00.
    if (hasPromptCredits || hasCaptureCredits) {
      return;
    }

    isEngineRunningRef.current = false;
    setIsEngineRunning(false);
    persistActiveSessionRecord({
      forcePersist: true,
      status: "completed",
      resetAfter: true,
    });
    const isFreeTrial =
      !curTok?.quota?.isAgentDemo &&
      (curTok?.quota?.planTier === "free_trial" ||
        (!curTok?.quota?.planTier && curTok?.quota?.paymentStatus !== "Paid"));

    if (isFreeTrial) {
      setFreeTrialRefillCountdownSec(15 * 60);
      setQuotaBlockedReason(
        "Free 5-Min Demo Complete — Next 5 free minutes unlock automatically in 15:00 (or Upgrade in Billing & Credits for continuous hours)."
      );
    } else {
      setQuotaBlockedReason(
        "Remaining time is 0 minutes. Ask the admin to add extra time, then click Reconnect."
      );
    }
  }, [applyQuotaSnapshot, captureLimit, capturesUsed, maxPrompts, persistActiveSessionRecord, promptsUsed]);

  // Background 20s quota sync with AdminStore (ONLY deducts elapsed seconds when Start actually ran)
  useEffect(() => {
    if (!isSessionLive || !activeSessionToken?.token) return;
    const intervalId = window.setInterval(() => {
      const currentTok = tokenStateRef.current?.token;
      if (!currentTok) return;
      const elapsed = unsyncedSecondsRef.current;
      unsyncedSecondsRef.current = 0;

      const syncPromise =
        elapsed > 0
          ? syncTokenElapsedSeconds(currentTok, elapsed)
          : fetchTokenQuota(currentTok);

      void syncPromise.then((res) => {
        if (res.ok) {
          applyQuotaSnapshot(res.quota);
        } else if (res.revoked) {
          setQuotaBlockedReason(
            res.error || "This token has been revoked by the administrator."
          );
          setIsEngineRunning(false);
          isEngineRunningRef.current = false;
        }
      });
    }, 20000);
    return () => window.clearInterval(intervalId);
  }, [isSessionLive, activeSessionToken?.token, applyQuotaSnapshot]);

  // 100% Free, non-hijacking scroll tracking:
  // Never force-scroll when the user is reading older answers down the feed.
  const handleFeedScroll = useCallback(() => {
    const el = feedRef.current;
    if (!el) return;
    const nearTop = el.scrollTop < 60;
    isAtTopRef.current = nearTop;
    setShowJumpToTop(!nearTop);
    if (nearTop) {
      setHasUnseenLatest(false);
    }
  }, []);

  const jumpToLatestTop = useCallback(() => {
    if (feedRef.current) {
      feedRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
    isAtTopRef.current = true;
    setShowJumpToTop(false);
    setHasUnseenLatest(false);
  }, []);

  // Never hijack feedRef.current.scrollTop automatically on streaming updates,
  // timer ticks, or audio levels. User scrolls 100% freely unless clicking Latest Answer.

  useEffect(() => {
    if (monitorGainRef.current) {
      // Only pass audio back to speakers for muted browser tab-only captures (system-loopback);
      // NEVER route mixed Call + Mic or physical Mic streams back to speakers (avoids echo/AEC muting the mic).
      const shouldPassToSpeakers =
        monitorAudio &&
        listenMode === "tab" &&
        selectedAudioInput === "system-loopback" &&
        !isDesktopApp();
      monitorGainRef.current.gain.value = shouldPassToSpeakers ? 1.0 : 0.0;
    }
  }, [monitorAudio, listenMode, selectedAudioInput]);

  const streamAnswerFromEndpoint = useCallback(
    async (
      qaId: string,
      endpoint:
        | "/api/incoming-question"
        | "/api/answer"
        | "/api/analyze-screen"
        | "/api/analyze-video",
      body: Record<string, unknown>,
      allowWhenPaused = false,
      opts?: {
        onServerWait?: () => void;
        allowGroqRetry?: boolean;
      }
    ) => {
      if (
        quotaBlockedReasonRef.current ||
        (!allowWhenPaused && !isEngineRunningRef.current) ||
        !isConnectedRef.current ||
        glitchActiveRef.current
      ) {
        setQaList((prev) =>
          prev.map((q) =>
            q.id === qaId
              ? {
                  ...q,
                  isStreaming: false,
                  error: quotaBlockedReasonRef.current
                    ? quotaBlockedReasonRef.current
                    : !allowWhenPaused && !isEngineRunningRef.current
                      ? "Software is paused. Click Start to resume AI answers and live listening."
                      : glitchActiveRef.current
                        ? "Network paused (Glitch active). Waiting to restore..."
                        : "Session disconnected. Click Reconnect (Alt+R).",
                }
              : q
          )
        );
        return;
      }

      // Never abort an already-running text/voice answer request when a new turn arrives —
      // let the old request finish cleanly so it never triggers false network errors.
      const isTextQuestionEndpoint =
        endpoint === "/api/incoming-question" || endpoint === "/api/answer";
      const controller = new AbortController();
      activeControllersRef.current.add(controller);
      abortRef.current = controller;

      const targetUrl = apiUrl(endpoint);
      if (!hasConfiguredBackend()) {
        activeControllersRef.current.delete(controller);
        const msg =
          "No live AI backend server URL is configured in Desktop mode. Open the ••• menu above and set your Crackpilot Node.js Server URL (e.g. http://localhost:3000).";
        console.error("[Crackpilot AI] Blocked request — no backend URL configured:", endpoint);
        setQaList((prev) =>
          prev.map((q) =>
            q.id === qaId ? { ...q, isStreaming: false, error: msg } : q
          )
        );
        return;
      }

      const requestStartedAt = performance.now();
      const speechEndedPerf = speechEndedAtPerfRef.current;
      speechEndedAtPerfRef.current = null;
      const latencyAnchorPerf =
        speechEndedPerf !== null &&
        requestStartedAt >= speechEndedPerf &&
        requestStartedAt - speechEndedPerf < 5000
          ? speechEndedPerf
          : requestStartedAt;
      let firstTokenRecorded = false;
      const seed = pendingTraceSeedRef.current;
      pendingTraceSeedRef.current = null;
      const traceId = `tr-${qaId}`;
      const audioSnapshot = audioDiagRef.current;
      const rawQ =
        typeof body.question === "string" && body.question.trim()
          ? body.question.trim()
          : seed?.rawTranscript || "Screen / Audio Question";

      pushPipelineTrace({
        id: traceId,
        timestamp: formatNow(),
        source: seed?.source || (body.image ? "capture" : "typed"),
        audioActive: audioSnapshot.active,
        audioMode: audioSnapshot.active ? audioSnapshot.modeLabel : "Typed / Manual",
        audioDbfs: audioSnapshot.active ? audioSnapshot.dbfs : null,
        audioWarning:
          audioSnapshot.signalState === "Clipping"
            ? "Mic clipping (> -2 dBFS)"
            : audioSnapshot.micError,
        sttMode: seed?.sttMode || (body.image ? "Screen Vision" : "Typed"),
        rawTranscript: seed?.rawTranscript || rawQ,
        cleanedTranscript: seed?.cleanedTranscript || rawQ,
        sttMs: seed?.sttMs ?? null,
        wsStatus: seed?.wsStatus || audioSnapshot.wsStatus,
        wsCloseCode: seed?.wsCloseCode ?? audioSnapshot.wsCloseCode,
        filterStatus: seed?.filterStatus || "PASSED",
        filterReason: seed?.filterReason || "direct_submit",
        backendHost: getApiBaseUrl() || window.location.origin,
        serverMs: null,
        gateMs: null,
        region: null,
        llmProvider: null,
        llmModel: null,
        httpStatus: null,
        ttftMs: null,
        serverTtftMs: null,
        totalMs: null,
        status: "streaming",
        errorMessage: null,
      });

      const canRetryGroqOnce =
        isTextQuestionEndpoint &&
        !body.image &&
        !body.imageBase64 &&
        opts?.allowGroqRetry !== false;

      const executeSingleAttempt = async (preferGroqOnly: boolean): Promise<{
        status: "ok" | "wait" | "ignored" | "retryable_fail" | "hard_fail";
        hardErrorMessage?: string;
        streamedAnswerText: string;
        resolvedEngine: string;
        resolvedQuestion: string;
      }> => {
        const payloadWithSession = {
          ...body,
          ...(preferGroqOnly ? { preferGroqOnly: true, force: true } : {}),
          sessionId:
            typeof body.sessionId === "string" && body.sessionId.trim()
              ? body.sessionId
              : clientSessionIdRef.current,
        };
        const resp = await fetch(targetUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Crackpilot-Session-Id": clientSessionIdRef.current,
          },
          signal: controller.signal,
          body: JSON.stringify(payloadWithSession),
        });

        const headerRegion = resp.headers.get("x-crackpilot-region");
        const headerApiVersion = resp.headers.get("x-crackpilot-api-version");
        const contentType = (resp.headers.get("content-type") || "").toLowerCase();
        let loggedApiVersion = false;
        const logApiVersionOnce = (ver?: string | null) => {
          if (loggedApiVersion) return;
          const resolvedVer = (ver || headerApiVersion || "").trim();
          if (!resolvedVer) return;
          loggedApiVersion = true;
          console.log(`[Crackpilot API] apiVersion=${resolvedVer}`, {
            endpoint,
          });
        };
        updatePipelineTrace(traceId, {
          httpStatus: resp.status,
          region: headerRegion || null,
        });

        if (resp.ok && contentType.includes("application/json")) {
          const jsonText = await resp.text();
          try {
            const parsed = JSON.parse(jsonText) as {
              apiVersion?: string;
              status?: string;
              ignored?: boolean;
              reason?: string;
            };
            logApiVersionOnce(parsed.apiVersion);
            if (parsed.status === "wait") {
              updatePipelineTrace(traceId, {
                filterStatus: "BLOCKED",
                filterReason: "server_wait",
                status: "blocked",
                totalMs: Math.round(performance.now() - requestStartedAt),
              });
              setQaList((prev) => prev.filter((q) => q.id !== qaId));
              setPromptsUsed((c) => Math.max(0, c - 1));
              opts?.onServerWait?.();
              return {
                status: "wait",
                streamedAnswerText: "",
                resolvedEngine: "AI",
                resolvedQuestion: rawQ,
              };
            }
            if (parsed.ignored) {
              updatePipelineTrace(traceId, {
                filterStatus: "BLOCKED",
                filterReason: parsed.reason || "backend_ignored",
                status: "blocked",
                totalMs: Math.round(performance.now() - requestStartedAt),
              });
              setQaList((prev) => prev.filter((q) => q.id !== qaId));
              setPromptsUsed((c) => Math.max(0, c - 1));
              return {
                status: "ignored",
                streamedAnswerText: "",
                resolvedEngine: "AI",
                resolvedQuestion: rawQ,
              };
            }
          } catch {
            // Fall through to failure handling if malformed JSON
          }
        }

        if (!resp.ok || !resp.body || !contentType.includes("text/event-stream")) {
          const errText = await resp.text().catch(() => "");
          if (
            (resp.status === 403 || resp.status === 429) &&
            contentType.includes("application/json")
          ) {
            try {
              const parsed = JSON.parse(errText) as {
                error?: string;
                quota?: AccountQuotaSnapshot;
                cooldownRemainingSec?: number;
                throttled?: boolean;
              };
              if (parsed.quota) applyQuotaSnapshot(parsed.quota);
              if (resp.status === 429 && parsed.throttled) {
                return {
                  status: "retryable_fail",
                  streamedAnswerText: "",
                  resolvedEngine: "AI",
                  resolvedQuestion: rawQ,
                };
              }
              if (resp.status === 429 && parsed.cooldownRemainingSec) {
                setDemoRefillCountdownSec(
                  Math.max(1, Math.ceil(parsed.cooldownRemainingSec))
                );
                return {
                  status: "hard_fail",
                  hardErrorMessage:
                    parsed.error ||
                    `16-question demo limit reached. Auto-refilling in ${Math.ceil(parsed.cooldownRemainingSec)}s...`,
                  streamedAnswerText: "",
                  resolvedEngine: "AI",
                  resolvedQuestion: rawQ,
                };
              }
              if (parsed.error) setQuotaBlockedReason(parsed.error);
              return {
                status: "hard_fail",
                hardErrorMessage:
                  parsed.error || "Account quota exhausted or suspended.",
                streamedAnswerText: "",
                resolvedEngine: "AI",
                resolvedQuestion: rawQ,
              };
            } catch {
              // Fall through
            }
          }
          const preview = errText.trim().slice(0, 160).replace(/\s+/g, " ");
          console.error(
            `[Crackpilot AI] Invalid response from ${targetUrl} (status=${resp.status}, content-type="${contentType || "none"}", preview="${preview}")`
          );
          if (!isTextQuestionEndpoint) {
            return {
              status: "hard_fail",
              hardErrorMessage: preview || `Server returned ${resp.status}`,
              streamedAnswerText: "",
              resolvedEngine: "AI",
              resolvedQuestion: rawQ,
            };
          }
          return {
            status: "retryable_fail",
            streamedAnswerText: "",
            resolvedEngine: "AI",
            resolvedQuestion: rawQ,
          };
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        let streamedAnswerText = "";
        let resolvedEngine = "AI";
        let sseError: string | null = null;
        let resolvedQuestion =
          typeof body.question === "string" && body.question.trim()
            ? body.question.trim()
            : "Screen / Audio Question";
        let latestTimings: {
          gateMs?: number | null;
          llmTtftMs?: number | null;
          serverTotalMs?: number;
          region?: string;
          engine?: string;
          model?: string;
          httpStatus?: number;
        } | undefined;

        const appendAnswerBodyChunk = (answerChunk: string) => {
          if (!answerChunk) return;
          streamedAnswerText += answerChunk;
          let measuredLatency: number | undefined;
          if (!firstTokenRecorded) {
            firstTokenRecorded = true;
            measuredLatency = Math.max(
              1,
              Math.round(performance.now() - latencyAnchorPerf)
            );
            updatePipelineTrace(traceId, {
              ttftMs: measuredLatency,
              serverTtftMs: latestTimings?.llmTtftMs ?? null,
              gateMs: latestTimings?.gateMs ?? null,
              region: latestTimings?.region || headerRegion || null,
              llmModel: latestTimings?.model || null,
            });
          }
          setQaList((prev) =>
            prev.map((q) => {
              if (q.id !== qaId) return q;
              let nextAns = q.answer + answerChunk;
              if (nextAns.startsWith('"') || nextAns.startsWith("“")) {
                nextAns = nextAns.slice(1).trimStart();
              }
              return {
                ...q,
                answer: nextAns,
                ...(measuredLatency !== undefined
                  ? { latencyMs: measuredLatency }
                  : {}),
              };
            })
          );
        };

        const questionHeaderParser = isTextQuestionEndpoint
          ? createQuestionHeaderStreamParser({
              onQuestion: (cleanedQ) => {
                resolvedQuestion = cleanedQ;
                setQaList((prev) =>
                  prev.map((q) =>
                    q.id === qaId ? { ...q, question: cleanedQ } : q
                  )
                );
              },
              onAnswerChunk: appendAnswerBodyChunk,
            })
          : null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            const raw = trimmed.slice(5).trim();
            if (!raw) continue;
            try {
              const payload = JSON.parse(raw) as {
                apiVersion?: string;
                chunk?: string;
                done?: boolean;
                error?: string;
                meta?: {
                  engine?: string;
                  model?: string;
                  cacheHit?: boolean;
                  source?: "cache" | "model";
                  promptVersion?: string;
                  region?: string;
                  gateMs?: number | null;
                  repairedQuestion?: string;
                };
                timings?: {
                  gateMs?: number | null;
                  llmTtftMs?: number | null;
                  serverTotalMs?: number;
                  region?: string;
                  engine?: string;
                  model?: string;
                  httpStatus?: number;
                };
                dsaData?: DsaTeleprompterData;
              };
              if (payload.apiVersion) {
                logApiVersionOnce(payload.apiVersion);
              }
              if (payload.timings) {
                latestTimings = payload.timings;
              }
              if (payload.meta?.engine) {
                const eng =
                  payload.meta.engine === "knowledge"
                    ? "Knowledge"
                    : payload.meta.engine === "anthropic"
                      ? "Claude"
                      : payload.meta.engine === "groq"
                        ? "Groq"
                        : payload.meta.engine === "openai"
                          ? "OpenAI"
                          : payload.meta.engine === "gemini"
                            ? "Gemini"
                            : "AI";
                const answerSource =
                  payload.meta.cacheHit ||
                  payload.meta.source === "cache" ||
                  payload.meta.engine === "knowledge"
                    ? "cache"
                    : `model: ${payload.meta.model || eng}`;
                resolvedEngine = eng;
                setLiveApiError(null);
                setQaList((prev) =>
                  prev.map((q) =>
                    q.id === qaId ? { ...q, engine: eng, answerSource } : q
                  )
                );
                updatePipelineTrace(traceId, {
                  llmProvider: eng,
                  llmModel: payload.meta.model || null,
                  region: payload.meta.region || headerRegion || null,
                  gateMs:
                    payload.meta.gateMs !== undefined
                      ? payload.meta.gateMs
                      : null,
                });
              }
              if (payload.dsaData) {
                const dsaPayload = payload.dsaData;
                resolvedQuestion = `${dsaPayload.problemContext.title} (${dsaPayload.problemContext.preferredLanguage})`;
                let measuredLatency: number | undefined;
                if (!firstTokenRecorded) {
                  firstTokenRecorded = true;
                  measuredLatency = Math.max(
                    1,
                    Math.round(performance.now() - requestStartedAt)
                  );
                  updatePipelineTrace(traceId, {
                    ttftMs: measuredLatency,
                    serverTtftMs: payload.timings?.llmTtftMs ?? null,
                    gateMs: payload.timings?.gateMs ?? null,
                    region: payload.timings?.region || headerRegion || null,
                    llmModel: payload.timings?.model || null,
                  });
                }
                setActiveProblemContext(dsaPayload.problemContext);
                activeProblemContextRef.current = dsaPayload.problemContext;
                const dsaModelSource = payload.timings?.model
                  ? `model: ${payload.timings.model}`
                  : undefined;
                setQaList((prev) =>
                  prev.map((q) =>
                    q.id === qaId
                      ? {
                          ...q,
                          question: resolvedQuestion,
                          dsaData: dsaPayload,
                          ...(dsaModelSource && !q.answerSource
                            ? { answerSource: dsaModelSource }
                            : {}),
                          ...(measuredLatency !== undefined
                            ? { latencyMs: measuredLatency }
                            : {}),
                        }
                      : q
                  )
                );
              }
              if (payload.chunk) {
                if (questionHeaderParser) {
                  questionHeaderParser.push(payload.chunk);
                } else {
                  appendAnswerBodyChunk(payload.chunk);
                }
              }
              if (payload.error) {
                sseError = payload.error;
              }
              if (payload.done) {
                questionHeaderParser?.flush();
                logApiVersionOnce(payload.apiVersion);
                updatePipelineTrace(traceId, {
                  status: "ok",
                  totalMs: Math.round(performance.now() - requestStartedAt),
                  serverMs:
                    payload.timings?.serverTotalMs ??
                    payload.timings?.llmTtftMs ??
                    null,
                  serverTtftMs: payload.timings?.llmTtftMs ?? null,
                  gateMs: payload.timings?.gateMs ?? null,
                  region: payload.timings?.region || headerRegion || null,
                  llmModel: payload.timings?.model || null,
                  httpStatus: payload.timings?.httpStatus ?? resp.status,
                });
                const fallbackDoneSource = payload.timings?.model
                  ? `model: ${payload.timings.model}`
                  : resolvedEngine
                    ? `model: ${resolvedEngine}`
                    : undefined;
                setQaList((prev) =>
                  prev.map((q) =>
                    q.id === qaId
                      ? {
                          ...q,
                          answer: q.answer
                            .trim()
                            .replace(/^["“]+/, "")
                            .replace(/["”]+$/, "")
                            .trim(),
                          ...(fallbackDoneSource && !q.answerSource
                            ? { answerSource: fallbackDoneSource }
                            : {}),
                          isStreaming: false,
                        }
                      : q
                  )
                );
              }
            } catch {
              // Ignore incomplete SSE lines
            }
          }
        }

        questionHeaderParser?.flush();
        logApiVersionOnce(headerApiVersion);

        if (sseError && !streamedAnswerText.trim()) {
          return {
            status: isTextQuestionEndpoint ? "retryable_fail" : "hard_fail",
            hardErrorMessage: sseError,
            streamedAnswerText: "",
            resolvedEngine,
            resolvedQuestion,
          };
        }

        return {
          status: "ok",
          streamedAnswerText,
          resolvedEngine,
          resolvedQuestion,
        };
      };

      try {
        let outcome = await executeSingleAttempt(false);

        // If a text request truly failed, try the Groq fallback once before surfacing the retry prompt.
        if (outcome.status === "retryable_fail" && canRetryGroqOnce) {
          console.warn(
            "[Crackpilot AI] Primary request failed, retrying once with Groq fallback..."
          );
          try {
            outcome = await executeSingleAttempt(true);
          } catch (retryErr) {
            if ((retryErr as Error).name === "AbortError") throw retryErr;
            outcome = {
              status: "retryable_fail",
              streamedAnswerText: "",
              resolvedEngine: "Groq",
              resolvedQuestion: rawQ,
            };
          }
        }

        if (outcome.status === "wait" || outcome.status === "ignored") {
          return;
        }

        if (outcome.status === "hard_fail" || outcome.status === "retryable_fail") {
          const finalErr =
            outcome.status === "hard_fail" && outcome.hardErrorMessage
              ? outcome.hardErrorMessage
              : "Couldn't get an answer, press Alt+A to retry";
          updatePipelineTrace(traceId, {
            status: "error",
            errorMessage: finalErr,
            totalMs: Math.round(performance.now() - requestStartedAt),
          });
          setQaList((prev) =>
            prev.map((q) =>
              q.id === qaId ? { ...q, isStreaming: false, error: finalErr } : q
            )
          );
          return;
        }

        const cleanedFinalAnswer = outcome.streamedAnswerText
          .trim()
          .replace(/^["“]+/, "")
          .replace(/["”]+$/, "")
          .trim();

        setQaList((prev) =>
          prev.map((q) =>
            q.id === qaId
              ? {
                  ...q,
                  answer: q.answer
                    .trim()
                    .replace(/^["“]+/, "")
                    .replace(/["”]+$/, "")
                    .trim(),
                  isStreaming: false,
                }
              : q
          )
        );

        // Automatically persist completed live Q&A turn to Session History (for JSON export)
        if (cleanedFinalAnswer) {
          const rec = ensureActiveSessionRecord();
          const newTurn: SessionTranscriptTurn = {
            id: qaId,
            timestamp: new Date().toISOString(),
            interviewer_question: outcome.resolvedQuestion,
            software_answer: cleanedFinalAnswer,
            candidate_response: "",
            engine: outcome.resolvedEngine,
          };
          const existingIdx = rec.turns.findIndex((t) => t.id === qaId);
          if (existingIdx >= 0) {
            rec.turns[existingIdx] = {
              ...rec.turns[existingIdx],
              ...newTurn,
              candidate_response: rec.turns[existingIdx].candidate_response || "",
            };
          } else {
            rec.turns.push(newTurn);
          }
          lastTurnAnsweredAtRef.current = Date.now();
          persistActiveSessionRecord();
        }
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          setQaList((prev) =>
            prev.map((q) => (q.id === qaId ? { ...q, isStreaming: false } : q))
          );
          return;
        }
        // Retry once with Groq fallback if initial fetch threw a network error
        if (canRetryGroqOnce) {
          console.warn(
            "[Crackpilot AI] Fetch failed, retrying once with Groq fallback:",
            err instanceof Error ? err.message : String(err)
          );
          try {
            const retryOutcome = await executeSingleAttempt(true);
            if (retryOutcome.status === "wait" || retryOutcome.status === "ignored") {
              return;
            }
            if (retryOutcome.status === "ok" && retryOutcome.streamedAnswerText.trim()) {
              setQaList((prev) =>
                prev.map((q) =>
                  q.id === qaId
                    ? {
                        ...q,
                        answer: q.answer
                          .trim()
                          .replace(/^["“]+/, "")
                          .replace(/["”]+$/, "")
                          .trim(),
                        isStreaming: false,
                      }
                    : q
                )
              );
              return;
            }
          } catch (retryErr) {
            if ((retryErr as Error).name === "AbortError") {
              setQaList((prev) =>
                prev.map((q) => (q.id === qaId ? { ...q, isStreaming: false } : q))
              );
              return;
            }
          }
        }
        const msg = isTextQuestionEndpoint
          ? "Couldn't get an answer, press Alt+A to retry"
          : err instanceof Error
            ? err.message
            : "Couldn't get an answer, press Alt+A to retry";
        updatePipelineTrace(traceId, {
          status: "error",
          errorMessage: msg,
          totalMs: Math.round(performance.now() - requestStartedAt),
        });
        setQaList((prev) =>
          prev.map((q) =>
            q.id === qaId ? { ...q, isStreaming: false, error: msg } : q
          )
        );
      } finally {
        activeControllersRef.current.delete(controller);
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
      }
    },
    [ensureActiveSessionRecord, persistActiveSessionRecord, pushPipelineTrace, updatePipelineTrace]
  );


  // SINGLE ENTRY POINT for every question sent to `/api/incoming-question`
  // (voice silence timer, 35s max-length cap, Alt+A manual, typed input, SSE, Quick Test).
  const submitTurn = useCallback(
    async (
      rawText: string,
      reason: "silence" | "manual" | "max-length",
      opts?: {
        fastMode?: boolean;
        allowWhenPaused?: boolean;
        fromVoiceBuffer?: boolean;
      }
    ) => {
      const fastMode = Boolean(opts?.fastMode);
      const allowWhenPaused = Boolean(opts?.allowWhenPaused);
      const fromVoiceBuffer = Boolean(opts?.fromVoiceBuffer);

      const openMs = fromVoiceBuffer
        ? transcriptAccRef.current.getElapsedMs() ||
          (dgUtteranceStartedAtRef.current > 0
            ? Math.max(0, Date.now() - dgUtteranceStartedAtRef.current)
            : 0)
        : 0;
      const originalStartedAtMs =
        dgUtteranceStartedAtRef.current > 0
          ? dgUtteranceStartedAtRef.current
          : openMs > 0
            ? Date.now() - openMs
            : null;

      const trimmedRaw = (rawText || "").replace(/\s+/g, " ").trim();
      const cleaned = sanitizePhoneticQuestion(trimmedRaw, profileRef.current);
      if (!cleaned) return;

      const wordCount = countMeaningfulWords(cleaned);
      // Never auto-send a buffer under 4 words (Alt+A / manual ignores all rules)
      if (reason !== "manual" && wordCount < MIN_AUTO_SEND_WORDS) {
        return;
      }

      if (quotaBlockedReasonRef.current) return;
      if (!allowWhenPaused && !isEngineRunningRef.current) return;
      if (!isConnectedRef.current) return;
      if (glitchActiveRef.current) return;

      // For automatic voice triggers, silently ignore casual room chatter (never drop incomplete setup)
      if (reason !== "manual") {
        const gateCheck = evaluateQuestionGate(cleaned, {
          profile: profileRef.current,
          isFinalAfterWait: true,
        });
        if (gateCheck.action === "ignore") {
          if (fromVoiceBuffer) {
            if (pauseTriggerTimerRef.current !== null) {
              window.clearTimeout(pauseTriggerTimerRef.current);
              pauseTriggerTimerRef.current = null;
            }
            if (maxUtteranceTimerRef.current !== null) {
              window.clearTimeout(maxUtteranceTimerRef.current);
              maxUtteranceTimerRef.current = null;
            }
            const ignoredCardId = liveQaCardIdRef.current;
            transcriptAccRef.current.flushAndReset();
            currentUtteranceBufferRef.current = "";
            liveQaCardIdRef.current = null;
            incompleteWaitExtendedRef.current = false;
            activeQuestionEpochRef.current += 1;
            orderedChunkTextsRef.current.clear();
            chunkSeqRef.current = 0;
            committedTextRef.current = [];
            liveTranscriptRef.current = "";
            interimTextRef.current = "";
            dgUtteranceStartedAtRef.current = 0;
            setHasBufferedSpeech(false);
            speechSessionStartedAtRef.current = 0;
            speechActiveRef.current = false;
            if (ignoredCardId) {
              setQaList((prev) => prev.filter((q) => q.id !== ignoredCardId));
            }
          }
          return;
        }
      }

      // Clear turn timers & snapshot/reset voice buffer cleanly before sending
      let targetCardId: string | null = null;
      if (fromVoiceBuffer) {
        if (pauseTriggerTimerRef.current !== null) {
          window.clearTimeout(pauseTriggerTimerRef.current);
          pauseTriggerTimerRef.current = null;
        }
        if (maxUtteranceTimerRef.current !== null) {
          window.clearTimeout(maxUtteranceTimerRef.current);
          maxUtteranceTimerRef.current = null;
        }
        targetCardId = liveQaCardIdRef.current;
        transcriptAccRef.current.flushAndReset();
        currentUtteranceBufferRef.current = "";
        liveQaCardIdRef.current = null;
        incompleteWaitExtendedRef.current = false;
        activeQuestionEpochRef.current += 1;
        orderedChunkTextsRef.current.clear();
        chunkSeqRef.current = 0;
        committedTextRef.current = [];
        liveTranscriptRef.current = "";
        interimTextRef.current = "";
        dgUtteranceStartedAtRef.current = 0;
        setHasBufferedSpeech(false);
        speechSessionStartedAtRef.current = 0;
        speechActiveRef.current = false;
      }

      console.log("[Crackpilot submitTurn]", {
        reason,
        openMs,
        text: cleaned,
      });

      if (maxPrompts <= 0) {
        setQaList((prev) => [
          {
            id: targetCardId || `quota-p0-${Date.now()}`,
            question: cleaned,
            answer:
              "Question generation is disabled (0 question quota) on your plan. Contact Admin to add questions.",
            timestamp: formatNow(),
            engine: "quota",
            isStreaming: false,
            isError: true,
          },
          ...prev,
        ]);
        return;
      }

      // Prevent accidental duplicate auto-triggers within 5s (manual Alt+A always sends immediately)
      const now = Date.now();
      const norm = cleaned.toLowerCase();
      if (
        reason !== "manual" &&
        lastAskedRef.current.text === norm &&
        now - lastAskedRef.current.at < 5000
      ) {
        if (targetCardId) {
          setQaList((prev) => prev.filter((q) => q.id !== targetCardId));
        }
        return;
      }
      lastAskedRef.current = { text: norm, at: now };

      setPromptsUsed((c) => Math.min(maxPrompts, c + 1));

      const qaId =
        targetCardId ||
        `qa-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      pendingTraceSeedRef.current = {
        source: fromVoiceBuffer ? "voice" : "typed",
        rawTranscript: trimmedRaw,
        cleanedTranscript: cleaned,
        sttMode: fromVoiceBuffer ? lastSttDiagRef.current.mode : "Typed",
        sttMs: fromVoiceBuffer ? lastSttDiagRef.current.sttMs : null,
        wsStatus: audioDiagRef.current.wsStatus,
        wsCloseCode: audioDiagRef.current.wsCloseCode,
        filterStatus: "PASSED",
        filterReason: `submitTurn:${reason}`,
      };
      if (fromVoiceBuffer) {
        speechEndedAtPerfRef.current = performance.now();
      }

      setQaList((prev) => {
        if (targetCardId && prev.some((q) => q.id === targetCardId)) {
          return prev.map((q) =>
            q.id === targetCardId
              ? {
                  ...q,
                  timestamp: formatNow(),
                  question: cleaned,
                  answer: "",
                  error: undefined,
                  isStreaming: true,
                }
              : q
          );
        }
        return [
          {
            id: qaId,
            timestamp: formatNow(),
            question: cleaned,
            answer: "",
            engine: "AI",
            isStreaming: true,
          },
          ...prev,
        ];
      });
      if (!isAtTopRef.current) {
        setHasUnseenLatest(true);
      }

      const cur = profileRef.current;
      const recentHistory = qaListRef.current
        .filter(
          (q) =>
            q.id !== "system-init" &&
            q.id !== qaId &&
            !q.isStreaming &&
            q.answer
        )
        .slice(0, 3)
        .reverse()
        .map((q) => ({ question: q.question, answer: q.answer }));

      const allowSavedAnswers = useSavedAnswersRef.current === true;
      const activeKnowledgePayload = allowSavedAnswers
        ? knowledgeEntriesRef.current
            .filter(
              (e) => e.active !== false && e.promptVersion === PROMPT_VERSION
            )
            .map(({ id, question, answer, category, active, promptVersion }) => ({
              id,
              question,
              answer,
              category,
              active,
              promptVersion,
            }))
        : [];

      await streamAnswerFromEndpoint(
        qaId,
        "/api/incoming-question",
        {
          token: tokenStateRef.current?.token,
          sessionId: clientSessionIdRef.current,
          question: cleaned,
          fastMode,
          force: reason === "manual",
          useSavedAnswers: allowSavedAnswers,
          promptVersion: PROMPT_VERSION,
          role: cur.role,
          experience: cur.experience,
          skills: cur.skills,
          resumeText: cur.resumeText,
          jdText: cur.jdText,
          answerLanguage: cur.answerLanguage,
          answerStyle: normalizeAnswerStyle(cur.answerStyle),
          dsaModeEnabled: Boolean(cur.dsaModeEnabled),
          preferredLanguage: normalizeProgrammingLanguage(cur.preferredLanguage),
          activeProblemContext: activeProblemContextRef.current,
          history: recentHistory,
          knowledgeEntries: activeKnowledgePayload,
        },
        allowWhenPaused,
        {
          allowGroqRetry: true,
          onServerWait: fromVoiceBuffer
            ? () => {
                // Server returned { status: "wait" }: restore the buffer text & keep listening (no error, no empty card)
                const restored = transcriptAccRef.current.restoreBuffer(
                  trimmedRaw,
                  originalStartedAtMs
                );
                committedTextRef.current = [
                  ...transcriptAccRef.current.getCommittedSegments(),
                ];
                currentUtteranceBufferRef.current =
                  transcriptAccRef.current.getCurrentUtteranceBuffer();
                liveTranscriptRef.current =
                  transcriptAccRef.current.getCurrentUtteranceBuffer();
                interimTextRef.current =
                  transcriptAccRef.current.getInterimText();
                if (originalStartedAtMs) {
                  dgUtteranceStartedAtRef.current = originalStartedAtMs;
                }
                setHasBufferedSpeech(transcriptAccRef.current.hasContent());
                if (restored) {
                  const previewId =
                    liveQaCardIdRef.current ||
                    `qa-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
                  liveQaCardIdRef.current = previewId;
                  setQaList((prev) => {
                    if (prev.some((q) => q.id === previewId)) {
                      return prev.map((q) =>
                        q.id === previewId
                          ? { ...q, question: restored, engine: "Listening", isStreaming: false, error: undefined }
                          : q
                      );
                    }
                    return [
                      {
                        id: previewId,
                        timestamp: formatNow(),
                        question: restored,
                        answer: "",
                        engine: "Listening",
                        isStreaming: false,
                      },
                      ...prev,
                    ];
                  });
                }
              }
            : undefined,
        }
      );
    },
    [maxPrompts, streamAnswerFromEndpoint]
  );

  // Sync live events (Dashboard Start Session, Target Profile updates, Python loopback audio)
  // Probed via /api/health first so static Vercel & standalone Electron never spam EventSource MIME errors
  const connectEventStream = useCallback(async (forceProbe = false): Promise<boolean> => {
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }

    const healthy = await probeBackendHealth(forceProbe);
    if (!healthy) {
      return false;
    }

    const eventsUrl = apiUrl("/api/events");
    try {
      const source = new EventSource(eventsUrl);
      source.onopen = () => {
        setIsConnected(true);
        setIsReconnecting(false);
      };
      source.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data) as {
            type?: string;
            question?: string;
            token?: SessionTokenState | null;
            tokenValue?: string;
            quota?: AccountQuotaSnapshot;
            profile?: TargetProfile;
            activeProblemContext?: ActiveProblemContext | null;
            entries?: KnowledgeEntry[];
            knowledgeEntries?: KnowledgeEntry[];
          };
          // NEVER auto-authenticate or overwrite activeSessionToken from SSE broadcasts
          if (data.type === "knowledge_updated" && Array.isArray(data.entries)) {
            knowledgeEntriesRef.current = data.entries;
          } else if (
            data.type === "connected" &&
            Array.isArray(data.knowledgeEntries)
          ) {
            knowledgeEntriesRef.current = data.knowledgeEntries;
          }
          if (data.type === "dsa_problem_updated" && data.activeProblemContext) {
            setActiveProblemContext(data.activeProblemContext);
            activeProblemContextRef.current = data.activeProblemContext;
          } else if (data.type === "dsa_problem_cleared") {
            setActiveProblemContext(null);
            activeProblemContextRef.current = null;
          } else if (
            data.type === "connected" &&
            data.activeProblemContext !== undefined
          ) {
            setActiveProblemContext(data.activeProblemContext);
            activeProblemContextRef.current = data.activeProblemContext;
          }
          if (
            data.type === "quota_updated" &&
            data.quota &&
            tokenStateRef.current?.token &&
            (!data.tokenValue || data.tokenValue === tokenStateRef.current.token)
          ) {
            applyQuotaSnapshot(data.quota);
          }
          if (
            data.type === "account_revoked" &&
            data.tokenValue &&
            data.tokenValue === tokenStateRef.current?.token
          ) {
            setQuotaBlockedReason(
              "Your token has been revoked by the administrator."
            );
            setIsEngineRunning(false);
            isEngineRunningRef.current = false;
          }
          if (data.profile) {
            onProfileChange(data.profile);
          }
          if (
            data.type === "incoming_question" &&
            data.question &&
            sessionActiveRef.current &&
            isEngineRunningRef.current
          ) {
            void submitTurn(data.question, "manual");
          }
        } catch (parseErr) {
          console.warn("[Crackpilot Overlay SSE] Malformed SSE payload:", parseErr);
        }
      };
      source.onerror = () => {
        console.warn(
          "[Crackpilot Overlay SSE] EventSource error on",
          eventsUrl,
          "— closing stream cleanly."
        );
        source.close();
        if (sseRef.current === source) {
          sseRef.current = null;
        }
      };
      sseRef.current = source;
      return true;
    } catch (err) {
      console.error("[Crackpilot Overlay SSE] Failed to open EventSource:", err);
      return false;
    }
  }, [applyQuotaSnapshot, onProfileChange, submitTurn]);

  useEffect(() => {
    void loadKnowledgeEntries().then((list) => {
      knowledgeEntriesRef.current = list;
    });
    const unsubLocal = subscribeLocalSync((msg) => {
      // Only sync target profile & knowledge engine silently; NEVER bypass authentication via BroadcastChannel
      if (msg.profile) onProfileChange(msg.profile);
      if (msg.type === "knowledge_updated" && Array.isArray(msg.knowledgeEntries)) {
        knowledgeEntriesRef.current = msg.knowledgeEntries;
      }
    });
    return () => {
      unsubLocal();
      sseRef.current?.close();
    };
  }, [onProfileChange]);

  useEffect(() => {
    const onOnline = () => {
      if (isEngineRunningRef.current && isConnectedRef.current && !glitchActiveRef.current) {
        void connectEventStream();
      }
    };
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("online", onOnline);
    };
  }, [connectEventStream]);

  const stopAudioListening = useCallback(() => {
    isListeningRef.current = false;
    setIsListening(false);
    setListenMode(null);
    setMonitorAudio(false);
    setAudioLevelPct(0);
    setAudioSilenceWarning(null);
    dgAudioFramesSentRef.current = 0;
    audioCapturedFramesRef.current = 0;
    if (audioZeroFrameWatchdogRef.current !== null) {
      window.clearTimeout(audioZeroFrameWatchdogRef.current);
      audioZeroFrameWatchdogRef.current = null;
    }
    committedTextRef.current = [];
    transcriptAccRef.current.reset();
    currentUtteranceBufferRef.current = "";
    interimTextRef.current = "";
    liveTranscriptRef.current = "";
    setHasBufferedSpeech(false);
    liveQaCardIdRef.current = null;
    analyserRef.current = null;

    activeQuestionEpochRef.current += 1;
    orderedChunkTextsRef.current.clear();
    inFlightChunksRef.current = 0;
    pendingFinalizeRef.current = null;
    incompleteWaitExtendedRef.current = false;
    noiseGateRef.current.reset();
    speechSessionStartedAtRef.current = 0;
    speechActiveRef.current = false;

    if (dgKeepAliveRef.current !== null) {
      window.clearInterval(dgKeepAliveRef.current);
      dgKeepAliveRef.current = null;
    }
    if (dgReconnectTimerRef.current !== null) {
      window.clearTimeout(dgReconnectTimerRef.current);
      dgReconnectTimerRef.current = null;
    }
    dgWsActiveRef.current = false;
    dgWsConnectingRef.current = false;
    if (dgWsRef.current) {
      try {
        if (dgWsRef.current.readyState === WebSocket.OPEN) {
          dgWsRef.current.send(JSON.stringify({ type: "CloseStream" }));
        }
        dgWsRef.current.onclose = null;
        dgWsRef.current.onerror = null;
        dgWsRef.current.onmessage = null;
        dgWsRef.current.close();
      } catch {
        // Ignore WebSocket close error
      }
      dgWsRef.current = null;
    }
    dgPendingPcmQueueRef.current = [];

    if (chunkTimerRef.current !== null) {
      window.clearInterval(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
    if (pauseTriggerTimerRef.current !== null) {
      window.clearTimeout(pauseTriggerTimerRef.current);
      pauseTriggerTimerRef.current = null;
    }
    if (maxUtteranceTimerRef.current !== null) {
      window.clearTimeout(maxUtteranceTimerRef.current);
      maxUtteranceTimerRef.current = null;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore
      }
      recognitionRef.current = null;
    }
    if (pcmProcessorRef.current) {
      try {
        pcmProcessorRef.current.onaudioprocess = null;
        pcmProcessorRef.current.disconnect();
      } catch {
        // Ignore
      }
      pcmProcessorRef.current = null;
    }
    preRollPcmRef.current = [];
    speechPcmRef.current = [];
    flushPcmUtteranceRef.current = null;

    if (audioCtxRef.current) {
      void audioCtxRef.current.close();
      audioCtxRef.current = null;
      monitorGainRef.current = null;
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((t) => t.stop());
      audioStreamRef.current = null;
    }
    if (extraAudioStreamsRef.current.length > 0) {
      extraAudioStreamsRef.current.forEach((s) =>
        s.getTracks().forEach((t) => t.stop())
      );
      extraAudioStreamsRef.current = [];
    }
    const standbyDiag: AudioInputDiagnostics = {
      active: false,
      modeLabel: "Standby",
      dbfs: -60,
      rms: 0,
      signalState: "Standby",
      wsStatus: "Idle",
      wsCloseCode: null,
      micError: micDiagError,
    };
    audioDiagRef.current = standbyDiag;
    setAudioDiag(standbyDiag);
  }, [micDiagError]);

  const stopScreenStream = useCallback(() => {
    if (videoScanTimerRef.current !== null) {
      window.clearInterval(videoScanTimerRef.current);
      videoScanTimerRef.current = null;
    }
    if (videoFrameIntervalRef.current !== null) {
      window.clearInterval(videoFrameIntervalRef.current);
      videoFrameIntervalRef.current = null;
    }
    setVideoScanCountdown(0);

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((t) => t.stop());
      screenStreamRef.current = null;
    }
    if (hiddenVideoRef.current) {
      hiddenVideoRef.current.srcObject = null;
    }
    setHasSharedScreen(false);
  }, []);

  const syncLivePreviewCard = useCallback((text: string) => {
    const normalized = text.replace(/\s+/g, " ").trim();
    if (!normalized) return;

    const phonetic = sanitizePhoneticQuestion(normalized, profileRef.current);
    const cleaned =
      extractCleanInterviewQuestion(phonetic || normalized, profileRef.current, {
        finalizePunctuation: false,
      }) ||
      phonetic ||
      normalized;

    if (!liveQaCardIdRef.current) {
      // Minimum Question Gate: NEVER create a Q card for 1-word fillers ("Sorry.", "Okay.", "Yes.")
      if (isBackgroundNoiseFiller(normalized) || isBackgroundNoiseFiller(cleaned)) {
        return;
      }
      const meaningfulWords = cleaned
        .split(/\s+/)
        .map((w) => w.replace(/[^a-zA-Z0-9.#+]/g, ""))
        .filter((w) => w.length > 0);
      if (meaningfulWords.length < 2) {
        return;
      }
      const id = `qa-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      liveQaCardIdRef.current = id;
      setQaList((prev) => [
        {
          id,
          timestamp: formatNow(),
          question: cleaned,
          answer: "",
          engine: "Listening",
          isStreaming: false,
        },
        ...prev,
      ]);
      return;
    }
    const activeId = liveQaCardIdRef.current;
    setQaList((prev) =>
      prev.map((q) => (q.id === activeId ? { ...q, question: cleaned } : q))
    );
  }, []);

  const rebuildLiveTranscript = useCallback(() => {
    const orderedChunks = Array.from(orderedChunkTextsRef.current.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, txt]) => txt.trim())
      .filter(Boolean);

    const tempAcc = new TranscriptAccumulator();
    for (const chunk of orderedChunks) {
      tempAcc.commitFinalSegment(chunk);
    }
    const merged = tempAcc.getCommittedText();
    committedTextRef.current = [...tempAcc.getCommittedSegments()];
    currentUtteranceBufferRef.current = merged;
    liveTranscriptRef.current = merged;
    setHasBufferedSpeech(Boolean(merged || interimTextRef.current));
    if (merged) {
      syncLivePreviewCard(merged);
    }
    return merged;
  }, [syncLivePreviewCard]);

  // Unified turn buffer timers (all in one place):
  // - Every new word (final or interim) restarts the silence timer:
  //   1.8s if the buffer has a real question, 4.0s if no question yet.
  // - Hard cap: sends after 35 seconds of total speech ("max-length").
  // - Auto-send never fires under 4 words (enforced inside submitTurn).
  const scheduleTurnTimers = useCallback(
    (displayText: string) => {
      const text = (displayText || "").replace(/\s+/g, " ").trim();
      if (!text) return;

      if (maxUtteranceTimerRef.current === null) {
        maxUtteranceTimerRef.current = window.setTimeout(() => {
          maxUtteranceTimerRef.current = null;
          const buffered =
            transcriptAccRef.current.getDisplayText() ||
            mergeTranscriptSegments([
              liveTranscriptRef.current,
              interimTextRef.current,
            ]);
          if (buffered.trim()) {
            void submitTurn(buffered, "max-length", { fromVoiceBuffer: true });
          }
        }, MAX_UTTERANCE_DISPATCH_MS);
      }

      if (pauseTriggerTimerRef.current !== null) {
        window.clearTimeout(pauseTriggerTimerRef.current);
      }
      const waitMs = getTurnSilenceWaitMs(text);
      pauseTriggerTimerRef.current = window.setTimeout(() => {
        pauseTriggerTimerRef.current = null;
        const buffered =
          transcriptAccRef.current.getDisplayText() ||
          mergeTranscriptSegments([
            liveTranscriptRef.current,
            interimTextRef.current,
          ]);
        if (buffered.trim()) {
          void submitTurn(buffered, "silence", { fromVoiceBuffer: true });
        }
      }, waitMs);
    },
    [submitTurn]
  );

  const transcribeWavBlob = useCallback(
    async (
      wavBlob: Blob,
      opts: {
        epoch: number;
        seq: number;
        isFinalFlush: boolean;
        fastMode?: boolean;
        manualForce?: boolean;
      }
    ) => {
      if (
        !isConnectedRef.current ||
        !isEngineRunningRef.current ||
        glitchActiveRef.current
      ) {
        return;
      }

      // Skip tiny/empty WAV buffers (< 0.4s @ 16kHz 16-bit mono = 44 + 12800 bytes)
      if (wavBlob.size < 44 + 12800) {
        if (opts.manualForce) {
          const buffered =
            transcriptAccRef.current.getDisplayText() ||
            mergeTranscriptSegments([
              liveTranscriptRef.current,
              interimTextRef.current,
            ]);
          if (buffered.trim()) {
            void submitTurn(buffered, "manual", {
              fastMode: Boolean(opts.fastMode),
              fromVoiceBuffer: true,
            });
          }
        }
        return;
      }

      if (!hasConfiguredBackend()) {
        setLiveApiError("Configure Server URL in Settings");
        return;
      }

      if (opts.manualForce) {
        pendingFinalizeRef.current = {
          fastMode: Boolean(opts.fastMode),
          forceFinalize: true,
          manualForce: true,
        };
      }

      inFlightChunksRef.current += 1;

      const curProfile = profileRef.current;
      const qs = new URLSearchParams({
        language: "en",
        role: curProfile.role || "",
        skills: (curProfile.skills || "").slice(0, 300),
      }).toString();
      const transcribeUrl = `${apiUrl("/api/transcribe")}?${qs}`;

      const sttStartedAt = performance.now();
      try {
        const resp = await fetch(transcribeUrl, {
          method: "POST",
          headers: {
            "Content-Type": "audio/wav",
          },
          body: wavBlob,
        });
        const sttMs = Math.round(performance.now() - sttStartedAt);
        const contentType = (resp.headers.get("content-type") || "").toLowerCase();
        const rawText = await resp.text();
        if (
          !contentType.includes("application/json") ||
          !rawText.trim() ||
          rawText.trim().startsWith("<")
        ) {
          console.error(
            `[Crackpilot Transcribe] Non-JSON response from ${transcribeUrl} (status=${resp.status}, content-type="${contentType || "none"}", preview="${rawText.trim().slice(0, 120)}")`
          );
          throw new Error(
            "Transcription server returned a non-JSON response. Check your Server URL in ••• Settings."
          );
        }
        let data: { text?: string; skipped?: boolean; error?: string };
        try {
          data = JSON.parse(rawText) as {
            text?: string;
            skipped?: boolean;
            error?: string;
          };
        } catch (parseErr) {
          console.error("[Crackpilot Transcribe] JSON parse failed:", parseErr);
          throw new Error("Transcription server returned invalid JSON.");
        }
        if (!resp.ok) {
          throw new Error(data.error || "Transcription failed.");
        }
        setLiveApiError(null);
        const cleanedChunk = (data.text || "").trim();
        lastSttDiagRef.current = {
          mode: "REST WAV",
          sttMs,
          rawTranscript: cleanedChunk,
          wsStatus: audioDiagRef.current.wsStatus,
          wsCloseCode: audioDiagRef.current.wsCloseCode,
        };
        if (!data.skipped && opts.epoch === activeQuestionEpochRef.current) {
          if (cleanedChunk.length > 0) {
            incompleteWaitExtendedRef.current = false;
            orderedChunkTextsRef.current.set(opts.seq, cleanedChunk);
            const merged = rebuildLiveTranscript();
            if (merged) {
              scheduleTurnTimers(merged);
            }
          }
        }
      } catch (err) {
        console.error("[Crackpilot Transcribe] Error:", err);
        const errMsg =
          err instanceof Error ? err.message : "Audio transcription error.";
        setLiveApiError(errMsg);
        const sttMs = Math.round(performance.now() - sttStartedAt);
        const audioSnap = audioDiagRef.current;
        pushPipelineTrace({
          id: `stt-err-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: formatNow(),
          source: "voice",
          audioActive: audioSnap.active,
          audioMode: audioSnap.modeLabel,
          audioDbfs: audioSnap.dbfs,
          audioWarning: audioSnap.micError,
          sttMode: "REST WAV",
          rawTranscript: "",
          cleanedTranscript: "",
          sttMs,
          wsStatus: audioSnap.wsStatus,
          wsCloseCode: audioSnap.wsCloseCode,
          filterStatus: "BLOCKED",
          filterReason: "stt_error",
          backendHost: getApiBaseUrl() || window.location.origin,
          serverMs: null,
          gateMs: null,
          region: null,
          llmProvider: null,
          llmModel: null,
          httpStatus: null,
          ttftMs: null,
          serverTtftMs: null,
          totalMs: sttMs,
          status: "error",
          errorMessage: errMsg,
        });
      } finally {
        inFlightChunksRef.current = Math.max(0, inFlightChunksRef.current - 1);
        if (
          inFlightChunksRef.current === 0 &&
          opts.epoch === activeQuestionEpochRef.current &&
          pendingFinalizeRef.current?.manualForce
        ) {
          const pendingManual = pendingFinalizeRef.current;
          pendingFinalizeRef.current = null;
          const buffered =
            transcriptAccRef.current.getDisplayText() ||
            mergeTranscriptSegments([
              liveTranscriptRef.current,
              interimTextRef.current,
            ]);
          if (buffered.trim()) {
            void submitTurn(buffered, "manual", {
              fastMode: pendingManual.fastMode,
              fromVoiceBuffer: true,
            });
          }
        }
      }
    },
    [pushPipelineTrace, rebuildLiveTranscript, scheduleTurnTimers, submitTurn]
  );

  // Manual instant flush trigger ("Answer Now" / Alt+A & Fast / Alt+X) — immediately
  // sends the buffered utterance via submitTurn(..., "manual"), ignoring all auto-wait rules.
  const handleAnswerNow = useCallback(
    (fastMode = false) => {
      if (pauseTriggerTimerRef.current !== null) {
        window.clearTimeout(pauseTriggerTimerRef.current);
        pauseTriggerTimerRef.current = null;
      }
      if (maxUtteranceTimerRef.current !== null) {
        window.clearTimeout(maxUtteranceTimerRef.current);
        maxUtteranceTimerRef.current = null;
      }
      if (flushPcmUtteranceRef.current && speechPcmRef.current.length > 0) {
        flushPcmUtteranceRef.current({ isFinalFlush: true, fastMode });
        return;
      }
      const buffered =
        transcriptAccRef.current.getDisplayText() ||
        mergeTranscriptSegments([
          liveTranscriptRef.current,
          interimTextRef.current,
        ]);
      if (buffered.trim()) {
        void submitTurn(buffered, "manual", {
          fastMode,
          fromVoiceBuffer: true,
        });
      }
    },
    [submitTurn]
  );

  // Prominent "Answer Now (Alt+A)" button & global Alt+A hotkey handler
  const handleInstantAnswerNow = useCallback(() => {
    if (
      !isConnectedRef.current ||
      !isEngineRunningRef.current ||
      glitchActiveRef.current
    ) {
      return;
    }
    if (
      transcriptAccRef.current.hasContent() ||
      currentUtteranceBufferRef.current ||
      liveTranscriptRef.current ||
      interimTextRef.current ||
      speechPcmRef.current.length > 0
    ) {
      handleAnswerNow(false);
      return;
    }
    // If no speech is buffered but the latest card failed, retry it immediately on Alt+A
    const failedCard = qaListRef.current.find(
      (q) => q.id !== "system-init" && Boolean(q.error) && !q.isStreaming
    );
    if (failedCard?.question) {
      void submitTurn(failedCard.question, "manual");
    }
  }, [handleAnswerNow, submitTurn]);

  // Pre-warm /api/incoming-question on speech start (throttled every 8s) so TLS + Groq + serverless are warm before speech ends
  const warmIncomingQuestionEndpoint = useCallback(() => {
    if (!hasConfiguredBackend()) return;
    const now = Date.now();
    if (now - lastWarmPingAtRef.current < 8000) return;
    lastWarmPingAtRef.current = now;
    void fetch(apiUrl("/api/incoming-question"), {
      method: "GET",
      cache: "no-store",
    }).catch(() => {});
  }, []);

  // Real-Time Continuous Deepgram Nova-2 WebSocket PCM Streaming
  // Captures native hardware audio (44.1kHz/48kHz), cleanly downmixes + resamples to exact 16,000 Hz
  // 16-bit mono Linear16 PCM, deduplicates all finalized vs interim text, and streams 100ms chunks
  // with 250ms endpointing, 650ms utterance_end, and 4.5s max-utterance auto-flush.
  const attachAudioMeter = useCallback(
    (
      audioStreamsInput: MediaStream | MediaStream[],
      monitor: boolean,
      allowWebSpeechFallback = false,
      enableMicNoiseGate = false,
      boostStream: MediaStream | null = null
    ) => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;

        const streams = (
          Array.isArray(audioStreamsInput) ? audioStreamsInput : [audioStreamsInput]
        ).filter((s) => s.getAudioTracks().length > 0);
        if (streams.length === 0) return;

        // Run ONE unified AudioContext at native device rate (44.1kHz / 48kHz) and perform
        // anti-aliased downsampling to 16,000 Hz in JS (eliminates dual-AudioContext stalls).
        const ctx = new AudioCtx();
        if (ctx.state === "suspended") {
          void ctx.resume().catch(() => {});
        }

        let sourceNode: AudioNode;
        if (streams.length > 1) {
          const compressor = ctx.createDynamicsCompressor();
          compressor.threshold.setValueAtTime(-18, ctx.currentTime);
          compressor.knee.setValueAtTime(18, ctx.currentTime);
          compressor.ratio.setValueAtTime(6, ctx.currentTime);
          compressor.attack.setValueAtTime(0.003, ctx.currentTime);
          compressor.release.setValueAtTime(0.2, ctx.currentTime);

          const masterGain = ctx.createGain();
          masterGain.gain.setValueAtTime(0.95, ctx.currentTime);
          compressor.connect(masterGain);

          for (const s of streams) {
            s.getAudioTracks().forEach((t) => {
              t.enabled = true;
            });
            const src = ctx.createMediaStreamSource(s);
            const trackGain = ctx.createGain();
            trackGain.gain.setValueAtTime(
              boostStream && s === boostStream ? 1.15 : 1.0,
              ctx.currentTime
            );
            src.connect(trackGain);
            trackGain.connect(compressor);
          }
          sourceNode = masterGain;
        } else {
          streams[0].getAudioTracks().forEach((t) => {
            t.enabled = true;
          });
          sourceNode = ctx.createMediaStreamSource(streams[0]);
        }

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.65;

        const gain = ctx.createGain();
        gain.gain.value = monitor ? 1.0 : 0.0;

        sourceNode.connect(analyser);
        analyser.connect(gain);
        gain.connect(ctx.destination);

        // ~85-128ms continuous low-latency PCM packets (4096 @ 44.1/48kHz, 2048 @ <=24kHz)
        // Accept 2 input channels so stereo loopback is downmixed cleanly without dropping either ear
        const bufferSize = ctx.sampleRate >= 32000 ? 4096 : 2048;
        const processor = ctx.createScriptProcessor(bufferSize, 2, 1);
        const silentSink = ctx.createGain();
        silentSink.gain.value = 0.0;
        sourceNode.connect(processor);
        processor.connect(silentSink);
        silentSink.connect(ctx.destination);

        const activeModeLabel =
          streams.length > 1
            ? "Call + Mic (Mixed)"
            : enableMicNoiseGate
              ? "Call / Mic"
              : "Microphone / Loopback";
        const initialDiag: AudioInputDiagnostics = {
          active: true,
          modeLabel: activeModeLabel,
          dbfs: -60,
          rms: 0,
          signalState: "Silence",
          wsStatus: "Connecting...",
          wsCloseCode: null,
          micError: null,
        };
        audioDiagRef.current = initialDiag;
        setAudioDiag(initialDiag);

        audioCtxRef.current = ctx;
        analyserRef.current = analyser;
        monitorGainRef.current = gain;
        pcmProcessorRef.current = processor;

        speechActiveRef.current = false;
        lastSpeechAtRef.current = 0;
        chunkStartedAtRef.current = Date.now();
        speechSessionStartedAtRef.current = 0;
        preRollPcmRef.current = [];
        speechPcmRef.current = [];
        transcriptAccRef.current.reset();
        currentUtteranceBufferRef.current = "";
        committedTextRef.current = [];
        liveTranscriptRef.current = "";
        interimTextRef.current = "";
        setHasBufferedSpeech(false);

        const startWebSpeechBackup = () => {
          if (
            !allowWebSpeechFallback ||
            !isListeningRef.current ||
            !isEngineRunningRef.current ||
            dgWsActiveRef.current ||
            recognitionRef.current ||
            isDesktopApp()
          ) {
            return;
          }
          const SpeechRecCtor =
            (
              window as unknown as {
                SpeechRecognition?: new () => SpeechRecognitionLike;
                webkitSpeechRecognition?: new () => SpeechRecognitionLike;
              }
            ).SpeechRecognition ||
            (
              window as unknown as {
                webkitSpeechRecognition?: new () => SpeechRecognitionLike;
              }
            ).webkitSpeechRecognition;
          if (!SpeechRecCtor) return;

          try {
            const rec = new SpeechRecCtor();
            rec.continuous = true;
            rec.interimResults = true;
            rec.lang = "en-US";

            rec.onresult = (event) => {
              if (dgWsActiveRef.current) return;
              recognitionWorkingRef.current = true;
              const now = Date.now();
              let interim = "";
              let finalChunk = "";
              for (let i = event.resultIndex; i < event.results.length; i++) {
                const text = event.results[i][0]?.transcript || "";
                if (event.results[i].isFinal) {
                  finalChunk += `${text} `;
                } else {
                  interim += text;
                }
              }

              const cleanedFinal = finalChunk.trim();
              const cleanedInterim = interim.trim();
              if (cleanedFinal) {
                transcriptAccRef.current.commitFinalSegment(cleanedFinal, now);
              }
              if (cleanedInterim) {
                transcriptAccRef.current.setInterim(cleanedInterim, now);
              } else if (cleanedFinal) {
                transcriptAccRef.current.setInterim("", now);
              }

              if (cleanedFinal || cleanedInterim) {
                incompleteWaitExtendedRef.current = false;
              }

              committedTextRef.current = [
                ...transcriptAccRef.current.getCommittedSegments(),
              ];
              currentUtteranceBufferRef.current =
                transcriptAccRef.current.getCurrentUtteranceBuffer();
              liveTranscriptRef.current =
                transcriptAccRef.current.getCurrentUtteranceBuffer();
              interimTextRef.current =
                transcriptAccRef.current.getInterimText();
              setHasBufferedSpeech(transcriptAccRef.current.hasContent());

              const display = transcriptAccRef.current.getDisplayText();
              if (display) {
                syncLivePreviewCard(display);
                if (cleanedFinal || cleanedInterim) {
                  scheduleTurnTimers(display);
                }
              }
            };

            rec.onerror = (ev) => {
              if (
                ev.error === "network" ||
                ev.error === "service-not-allowed" ||
                ev.error === "not-allowed"
              ) {
                recognitionWorkingRef.current = false;
                try {
                  rec.onend = null;
                  rec.stop();
                } catch {
                  // Ignore
                }
              }
            };

            rec.onend = () => {
              if (
                isListeningRef.current &&
                isEngineRunningRef.current &&
                !dgWsActiveRef.current
              ) {
                try {
                  rec.start();
                } catch {
                  recognitionWorkingRef.current = false;
                }
              }
            };

            recognitionRef.current = rec;
            rec.start();
          } catch {
            recognitionWorkingRef.current = false;
          }
        };

        // Open continuous Deepgram Nova-3 WebSocket (direct short-lived JWT or Express /ws/deepgram proxy)
        const openDeepgramLiveSocket = async (attempt = 0) => {
          if (!isListeningRef.current || !isEngineRunningRef.current) return;
          if (!hasConfiguredBackend()) {
            dgWsConnectingRef.current = false;
            startWebSpeechBackup();
            return;
          }
          dgWsConnectingRef.current = true;
          try {
            type DgTokenCfg = {
              ok?: boolean;
              mode?: "bearer" | "proxy" | "fallback";
              token?: string;
              wsUrl?: string;
              fallbackWsUrl?: string;
              wsPath?: string;
            };
            let cfg: DgTokenCfg | null = null;
            const cached = prefetchedDgConfigRef.current;
            if (attempt === 0 && cached && Date.now() - cached.fetchedAt < 45_000) {
              cfg = cached.cfg;
              prefetchedDgConfigRef.current = null;
            } else {
              const tokenRes = await fetch(apiUrl("/api/deepgram-token"), {
                method: "GET",
                cache: "no-store",
              });
              if (!tokenRes.ok) {
                dgWsConnectingRef.current = false;
                startWebSpeechBackup();
                return;
              }
              cfg = (await tokenRes.json()) as DgTokenCfg;
            }
            if (!isListeningRef.current || !isEngineRunningRef.current) {
              dgWsConnectingRef.current = false;
              return;
            }
            if (!cfg || !cfg.ok || cfg.mode === "fallback") {
              dgWsConnectingRef.current = false;
              audioDiagRef.current = {
                ...audioDiagRef.current,
                wsStatus: "REST WAV Fallback",
                wsCloseCode: null,
              };
              setAudioDiag(audioDiagRef.current);
              startWebSpeechBackup();
              return;
            }

            let ws: WebSocket | null = null;
            let activeModel: "nova-3" | "nova-2" = attempt > 0 ? "nova-2" : "nova-3";
            if (cfg.mode === "bearer" && cfg.token && cfg.wsUrl) {
              const targetWsUrl =
                attempt > 0 && cfg.fallbackWsUrl ? cfg.fallbackWsUrl : cfg.wsUrl;
              activeModel = targetWsUrl.includes("model=nova-2") ? "nova-2" : "nova-3";
              console.log(`[Crackpilot STT] Final Deepgram URL: ${targetWsUrl}`);
              ws = new WebSocket(targetWsUrl, ["bearer", cfg.token]);
            } else if (cfg.mode === "proxy" && cfg.wsPath) {
              const httpBase = apiUrl(cfg.wsPath);
              const absHttp = /^https?:\/\//i.test(httpBase)
                ? httpBase
                : `${window.location.origin}${httpBase.startsWith("/") ? httpBase : `/${httpBase}`}`;
              const proxyWsUrl = absHttp.replace(/^http/i, "ws");
              console.log(
                `[Crackpilot STT] Final Deepgram Proxy URL: ${proxyWsUrl} (upstream=${cfg.wsUrl || "nova-3"})`
              );
              ws = new WebSocket(proxyWsUrl);
            }

            if (!ws) {
              dgWsConnectingRef.current = false;
              audioDiagRef.current = {
                ...audioDiagRef.current,
                wsStatus: "REST WAV Fallback",
                wsCloseCode: null,
              };
              setAudioDiag(audioDiagRef.current);
              startWebSpeechBackup();
              return;
            }
            ws.binaryType = "arraybuffer";
            dgWsRef.current = ws;
            let opened = false;

            ws.onopen = () => {
              opened = true;
              dgWsConnectingRef.current = false;
              if (!isListeningRef.current || dgWsRef.current !== ws) {
                ws?.close();
                return;
              }
              dgWsActiveRef.current = true;
              console.log(
                `[Crackpilot STT] Deepgram WebSocket connected (${cfg?.mode}) using model=${activeModel}`
              );
              setLiveApiError(null);
              audioDiagRef.current = {
                ...audioDiagRef.current,
                wsStatus: cfg?.mode === "proxy" ? "WS Proxy Open" : "WS Direct Open",
                wsCloseCode: null,
              };
              setAudioDiag(audioDiagRef.current);
              // Flush any early 16kHz PCM frames captured while the socket was handshaking
              const queuedFrames = dgPendingPcmQueueRef.current.splice(0);
              for (const buf of queuedFrames) {
                try {
                  ws.send(buf);
                  dgAudioFramesSentRef.current += 1;
                } catch {
                  break;
                }
              }
              if (dgAudioFramesSentRef.current > 0) {
                setAudioSilenceWarning(null);
              }
              // Stop Web Speech backup if running so Deepgram WS is single source of truth
              if (recognitionRef.current) {
                try {
                  recognitionRef.current.onend = null;
                  recognitionRef.current.stop();
                } catch {
                  // Ignore
                }
                recognitionRef.current = null;
                recognitionWorkingRef.current = false;
              }
              if (dgKeepAliveRef.current !== null) {
                window.clearInterval(dgKeepAliveRef.current);
              }
              // KeepAlive heartbeat every 5 seconds while audio stream is active so
              // silent periods during an interview never drop the Deepgram WebSocket.
              dgKeepAliveRef.current = window.setInterval(() => {
                if (dgWsRef.current && dgWsRef.current.readyState === WebSocket.OPEN) {
                  try {
                    dgWsRef.current.send(JSON.stringify({ type: "KeepAlive" }));
                  } catch {
                    // Ignore
                  }
                }
              }, DEEPGRAM_KEEPALIVE_INTERVAL_MS);
            };

            ws.onmessage = (event) => {
              if (!isListeningRef.current || !isEngineRunningRef.current) return;
              if (typeof event.data !== "string") return;
              try {
                const msg = JSON.parse(event.data) as {
                  type?: string;
                  is_final?: boolean;
                  speech_final?: boolean;
                  channel?: {
                    alternatives?: Array<{
                      transcript?: string;
                      confidence?: number;
                    }>;
                  };
                };

                const result = transcriptAccRef.current.ingestDeepgramEvent(
                  msg,
                  Date.now(),
                  { fastCompleteTrigger: true }
                );

                // Sync mirror refs cleanly from single-source-of-truth TranscriptAccumulator.
                // `currentUtteranceBufferRef` accumulates `is_final: true` chunks and clears
                // immediately upon dispatch (450ms post-final / 2.2s hard cap / UtteranceEnd / Alt+X).
                committedTextRef.current = [
                  ...transcriptAccRef.current.getCommittedSegments(),
                ];
                currentUtteranceBufferRef.current =
                  transcriptAccRef.current.getCurrentUtteranceBuffer();
                liveTranscriptRef.current =
                  transcriptAccRef.current.getCurrentUtteranceBuffer();
                interimTextRef.current =
                  transcriptAccRef.current.getInterimText();
                setHasBufferedSpeech(transcriptAccRef.current.hasContent());

                if (result.didUpdate && result.displayText) {
                  incompleteWaitExtendedRef.current = false;
                  syncLivePreviewCard(result.displayText);
                  if (dgUtteranceStartedAtRef.current === 0) {
                    dgUtteranceStartedAtRef.current = Date.now();
                    warmIncomingQuestionEndpoint();
                  }
                  const wsSttMs = Math.max(
                    1,
                    Date.now() - dgUtteranceStartedAtRef.current
                  );
                  lastSttDiagRef.current = {
                    mode: "Deepgram WS",
                    sttMs: wsSttMs,
                    rawTranscript: result.displayText,
                    wsStatus: audioDiagRef.current.wsStatus,
                    wsCloseCode: null,
                  };
                }

                // Deepgram is_final, speech_final, and UtteranceEnd ONLY add text to the buffer
                // and restart our own silence timer (1.8s / 4.0s) + 35s max-length timer.
                if (result.silenceTimerActionMs === -1) {
                  if (pauseTriggerTimerRef.current !== null) {
                    window.clearTimeout(pauseTriggerTimerRef.current);
                    pauseTriggerTimerRef.current = null;
                  }
                } else if (result.silenceTimerActionMs > 0 && result.displayText) {
                  scheduleTurnTimers(result.displayText);
                }
              } catch {
                // Ignore non-JSON frames
              }
            };

            ws.onerror = () => {
              dgWsActiveRef.current = false;
              audioDiagRef.current = {
                ...audioDiagRef.current,
                wsStatus: "WS Error -> REST WAV",
              };
              setAudioDiag(audioDiagRef.current);
            };

            ws.onclose = (ev) => {
              audioDiagRef.current = {
                ...audioDiagRef.current,
                wsStatus: `Closed (${ev.code}) -> REST WAV`,
                wsCloseCode: ev.code,
              };
              setAudioDiag(audioDiagRef.current);
              if (dgKeepAliveRef.current !== null) {
                window.clearInterval(dgKeepAliveRef.current);
                dgKeepAliveRef.current = null;
              }
              if (dgWsRef.current === ws) {
                dgWsRef.current = null;
              }
              dgWsActiveRef.current = false;
              if (
                !opened &&
                attempt === 0 &&
                cfg?.mode === "bearer" &&
                cfg.fallbackWsUrl &&
                isListeningRef.current &&
                isEngineRunningRef.current
              ) {
                console.warn(
                  `[Crackpilot STT] Deepgram nova-3 closed (${ev.code}) before open, retrying once with nova-2`
                );
                void openDeepgramLiveSocket(1);
                return;
              }
              dgWsConnectingRef.current = false;
              if (
                isListeningRef.current &&
                isEngineRunningRef.current &&
                attempt < 1
              ) {
                dgReconnectTimerRef.current = window.setTimeout(() => {
                  void openDeepgramLiveSocket(attempt + 1);
                }, 800);
              } else if (isListeningRef.current && isEngineRunningRef.current) {
                startWebSpeechBackup();
              }
            };
          } catch (wsErr) {
            dgWsConnectingRef.current = false;
            console.warn("[Crackpilot Audio] Deepgram live WS fallback:", wsErr);
            startWebSpeechBackup();
          }
        };

        // Emergency WAV fallback (ONLY used if Deepgram WS is unavailable).
        // Transcribes chunks into the shared turn buffer; NEVER submits directly on short pauses.
        const FALLBACK_PAUSE_MS = 1800;
        const FALLBACK_MAX_UTTERANCE_MS = MAX_UTTERANCE_DISPATCH_MS;

        const maxPreRollFrames = Math.max(
          1,
          Math.ceil((ctx.sampleRate * 0.25) / bufferSize)
        );

        const calibrationEndsAt = Date.now() + 200;
        let isCalibratingNoise = true;
        let noiseSampleSum = 0;
        let noiseSampleCount = 0;
        let noiseFloorRms = 0.0025;

        const flushSpeechToWav = (opts?: {
          isFinalFlush?: boolean;
          fastMode?: boolean;
        }) => {
          const isFinalFlush = Boolean(opts?.isFinalFlush);
          const fastMode = Boolean(opts?.fastMode);

          if (isFinalFlush) {
            speechActiveRef.current = false;
          }

          const frames = speechPcmRef.current.splice(0);
          chunkStartedAtRef.current = Date.now();

          if (dgWsActiveRef.current || recognitionWorkingRef.current) {
            if (isFinalFlush) {
              const buffered =
                transcriptAccRef.current.getDisplayText() ||
                mergeTranscriptSegments([
                  liveTranscriptRef.current,
                  interimTextRef.current,
                ]);
              if (buffered.trim()) {
                void submitTurn(buffered, "manual", {
                  fastMode,
                  fromVoiceBuffer: true,
                });
              }
            }
            return;
          }

          const epoch = activeQuestionEpochRef.current;
          const seq = ++chunkSeqRef.current;

          const encoded =
            frames.length > 0
              ? encodePcm16WavBlob(frames, ctx.sampleRate, {
                  targetSampleRate: 16000,
                  minDurationSec: 0.4,
                })
              : null;

          if (!encoded) {
            if (isFinalFlush) {
              const buffered =
                transcriptAccRef.current.getDisplayText() ||
                mergeTranscriptSegments([
                  liveTranscriptRef.current,
                  interimTextRef.current,
                ]);
              if (buffered.trim()) {
                void submitTurn(buffered, "manual", {
                  fastMode,
                  fromVoiceBuffer: true,
                });
              }
            }
            return;
          }

          void transcribeWavBlob(encoded.blob, {
            epoch,
            seq,
            isFinalFlush,
            fastMode,
            manualForce: isFinalFlush,
          });
        };

        flushPcmUtteranceRef.current = flushSpeechToWav;

        const analyserTimeDomainBuf = new Float32Array(analyser.fftSize);
        noiseGateRef.current.reset();

        const sendPcm16ToDeepgram = (ws: WebSocket, pcm16: Int16Array) => {
          if (pcm16.length === 0) return;
          try {
            const byteView = (pcm16.buffer as ArrayBuffer).slice(
              pcm16.byteOffset,
              pcm16.byteOffset + pcm16.byteLength
            );
            ws.send(byteView);
            dgAudioFramesSentRef.current += 1;
            if (dgAudioFramesSentRef.current === 1) {
              setAudioSilenceWarning(null);
            }
          } catch {
            // Ignore transient send error
          }
        };

        processor.onaudioprocess = (ev) => {
          if (!isListeningRef.current) return;
          const channelCount = ev.inputBuffer.numberOfChannels;
          if (channelCount === 0) return;

          const channels: Float32Array[] = [];
          for (let c = 0; c < channelCount; c++) {
            channels.push(ev.inputBuffer.getChannelData(c));
          }
          const monoInput = downmixToMonoFloat32(channels);
          if (monoInput.length === 0) return;

          const liveLevel = computeRmsAndDb(monoInput);
          if (liveLevel.rms > 0.00001) {
            audioCapturedFramesRef.current += 1;
            if (audioCapturedFramesRef.current === 1) {
              setAudioSilenceWarning(null);
            }
          }
          const nextSignalState: AudioInputDiagnostics["signalState"] =
            liveLevel.db > -2
              ? "Clipping"
              : liveLevel.rms > 0.0035
                ? "Speech"
                : "Silence";
          audioDiagRef.current = {
            ...audioDiagRef.current,
            active: true,
            dbfs: Math.round(liveLevel.db),
            rms: Number(liveLevel.rms.toFixed(4)),
            signalState: nextSignalState,
          };
          const nowLevelMs = Date.now();
          if (nowLevelMs - lastAudioLevelUiAtRef.current >= 120) {
            lastAudioLevelUiAtRef.current = nowLevelMs;
            const normPct = Math.min(
              100,
              Math.max(0, Math.round(((liveLevel.db + 58) / 48) * 100))
            );
            setAudioLevelPct((prev) =>
              Math.abs(prev - normPct) >= 5 ? normPct : prev
            );
          }
          if (showDiagnosticsPanelRef.current) {
            const nowDiagMs = Date.now();
            if (nowDiagMs - lastAudioDiagPushAtRef.current >= 240) {
              lastAudioDiagPushAtRef.current = nowDiagMs;
              setAudioDiag(audioDiagRef.current);
            }
          }

          // Primary zero-lag path: stream exact 16,000 Hz 16-bit mono Linear16 PCM to Deepgram
          const ws = dgWsRef.current;
          if (
            (ws && ws.readyState === WebSocket.CONNECTING) ||
            (!ws && dgWsConnectingRef.current)
          ) {
            const pcm16 = downsampleFloat32ToInt16(
              monoInput,
              ctx.sampleRate,
              16000
            );
            if (pcm16.length > 0) {
              const byteView = (pcm16.buffer as ArrayBuffer).slice(
                pcm16.byteOffset,
                pcm16.byteOffset + pcm16.byteLength
              );
              const queue = dgPendingPcmQueueRef.current;
              queue.push(byteView);
              if (queue.length > 60) {
                queue.shift();
              }
            }
            return;
          }
          if (ws && ws.readyState === WebSocket.OPEN) {
            if (enableMicNoiseGate) {
              // Apply raised energy noise gate (-46/-52 dBFS) with ~400ms duration pre-roll ring buffer
              // so opening words ("What is a...") are sent first when voice starts.
              const gateDecision = noiseGateRef.current.processFrame(
                monoInput,
                nowLevelMs,
                liveLevel.rms,
                ctx.sampleRate
              );
              if (!gateDecision.shouldStreamToStt) {
                return;
              }
              if (gateDecision.preRollFrames.length > 0) {
                warmIncomingQuestionEndpoint();
                for (const preFrame of gateDecision.preRollFrames) {
                  const prePcm16 = downsampleFloat32ToInt16(
                    preFrame,
                    ctx.sampleRate,
                    16000
                  );
                  sendPcm16ToDeepgram(ws, prePcm16);
                }
              }
              if (gateDecision.sendDigitalSilence) {
                const silenceLen = Math.max(
                  1,
                  Math.floor(monoInput.length / (ctx.sampleRate / 16000))
                );
                sendPcm16ToDeepgram(ws, new Int16Array(silenceLen));
                return;
              }
            } else if (liveLevel.rms > 0.011) {
              warmIncomingQuestionEndpoint();
            }

            const pcm16 = downsampleFloat32ToInt16(
              monoInput,
              ctx.sampleRate,
              16000
            );
            sendPcm16ToDeepgram(ws, pcm16);
            return;
          }

          // Secondary fallback ONLY if WebSocket is unavailable and Web Speech is not running
          if (recognitionWorkingRef.current) return;

          const frameCopy = new Float32Array(monoInput.length);
          frameCopy.set(monoInput);

          let sumSq = 0;
          for (let i = 0; i < frameCopy.length; i++) {
            sumSq += frameCopy[i] * frameCopy[i];
          }
          const rms = Math.sqrt(sumSq / frameCopy.length);
          const now = Date.now();

          if (isCalibratingNoise) {
            noiseSampleSum += rms;
            noiseSampleCount += 1;
            preRollPcmRef.current.push(frameCopy);
            if (preRollPcmRef.current.length > maxPreRollFrames) {
              preRollPcmRef.current.shift();
            }
            if (now >= calibrationEndsAt) {
              const avgAmbient =
                noiseSampleCount > 0 ? noiseSampleSum / noiseSampleCount : 0.002;
              noiseFloorRms = Math.min(0.012, Math.max(0.001, avgAmbient));
              isCalibratingNoise = false;
            }
            return;
          }

          // Permissive VAD thresholds so normal conversational speech is picked up on the very first attempt
          const speechStartThreshold = Math.min(
            0.025,
            Math.max(0.0028, noiseFloorRms * 1.35 + 0.0012)
          );
          const speechSustainThreshold = Math.min(
            0.018,
            Math.max(0.002, noiseFloorRms * 1.15 + 0.0008)
          );
          const activeThreshold = speechActiveRef.current
            ? speechSustainThreshold
            : speechStartThreshold;

          if (rms > activeThreshold) {
            if (pauseTriggerTimerRef.current !== null) {
              window.clearTimeout(pauseTriggerTimerRef.current);
              pauseTriggerTimerRef.current = null;
            }
            if (!speechActiveRef.current) {
              speechActiveRef.current = true;
              chunkStartedAtRef.current = now;
              if (speechSessionStartedAtRef.current === 0) {
                speechSessionStartedAtRef.current = now;
              }
              const preRoll = preRollPcmRef.current.splice(0);
              speechPcmRef.current = [...preRoll, frameCopy];
            } else {
              speechPcmRef.current.push(frameCopy);
            }
            lastSpeechAtRef.current = now;

            if (now - chunkStartedAtRef.current >= FALLBACK_MAX_UTTERANCE_MS) {
              flushSpeechToWav({ isFinalFlush: false, fastMode: false });
            }
          } else if (speechActiveRef.current) {
            speechPcmRef.current.push(frameCopy);
            const silenceMs = now - lastSpeechAtRef.current;
            const chunkMs = now - chunkStartedAtRef.current;

            if (silenceMs >= FALLBACK_PAUSE_MS) {
              flushSpeechToWav({ isFinalFlush: false, fastMode: false });
            } else if (chunkMs >= FALLBACK_MAX_UTTERANCE_MS) {
              flushSpeechToWav({ isFinalFlush: false, fastMode: false });
            }
          } else {
            noiseFloorRms = Math.min(
              0.012,
              Math.max(0.001, noiseFloorRms * 0.96 + rms * 0.04)
            );
            preRollPcmRef.current.push(frameCopy);
            if (preRollPcmRef.current.length > maxPreRollFrames) {
              preRollPcmRef.current.shift();
            }
          }
        };

        // Start Deepgram socket AFTER audio capture callback is armed so opening frames are queued, never dropped
        void openDeepgramLiveSocket(0);

        // Audio level animation is isolated inside memoized AudioLevelMeter (GPU scaleX, 0 parent re-renders)
      } catch (err) {
        console.warn("[Crackpilot Audio] Web Audio live stream init warning:", err);
      }
    },
    [
      scheduleTurnTimers,
      submitTurn,
      syncLivePreviewCard,
      transcribeWavBlob,
      warmIncomingQuestionEndpoint,
    ]
  );

  // Capture purely from Physical Microphone with echoCancellation, noiseSuppression, and autoGainControl
  // and zero system loopback mixing. Web Speech backup ONLY starts if Deepgram WS fails.
  const startMicrophoneAudio = useCallback(
    async (deviceId?: string) => {
      if (!isEngineRunningRef.current || !isConnectedRef.current) {
        return;
      }
      stopAudioListening();
      recognitionWorkingRef.current = false;

      try {
        const audioConstraint: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        };
        if (deviceId && deviceId !== "default" && deviceId !== "system-loopback") {
          audioConstraint.deviceId = { exact: deviceId };
        }

        let micStream: MediaStream;
        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraint,
          });
        } catch {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        }

        if (!isEngineRunningRef.current) {
          micStream.getTracks().forEach((t) => t.stop());
          return;
        }

        // Refresh device labels now that microphone permission is granted
        void refreshAudioInputDevices();

        audioStreamRef.current = micStream;
        isListeningRef.current = true;
        setIsListening(true);
        setListenMode("mic");
        setMonitorAudio(true);

        attachAudioMeter(micStream, false, true, true);
        setMicDiagError(null);
      } catch (err) {
        console.error("[Crackpilot Audio] Microphone capture error:", err);
        const errName = err instanceof Error ? err.name : "";
        const errMsg = err instanceof Error ? err.message : "";
        if (
          errName === "NotAllowedError" ||
          errName === "PermissionDeniedError" ||
          /denied|permission/i.test(errMsg)
        ) {
          setMicDiagError("Mic Permission Denied");
        } else if (errName === "NotFoundError") {
          setMicDiagError("No Microphone Detected");
        } else {
          setMicDiagError(errMsg || "Mic Capture Error");
        }
      }
    },
    [
      attachAudioMeter,
      refreshAudioInputDevices,
      stopAudioListening,
    ]
  );

  // Capture System / Loopback / Meeting Tab Audio (interviewer audio via display media loopback)
  const startTabSystemAudio = useCallback(async () => {
    if (!isEngineRunningRef.current || !isConnectedRef.current) {
      return;
    }
    stopAudioListening();
    recognitionWorkingRef.current = false;

    try {
      let displayStream: MediaStream;
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            suppressLocalAudioPlayback: false,
          } as MediaTrackConstraints,
        });
      } catch {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
      }

      if (!isEngineRunningRef.current) {
        displayStream.getTracks().forEach((t) => t.stop());
        return;
      }

      screenStreamRef.current = displayStream;
      setHasSharedScreen(true);

      const videoTrack = displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => stopScreenStream();
      }
      if (hiddenVideoRef.current) {
        hiddenVideoRef.current.srcObject = displayStream;
        await hiddenVideoRef.current.play();
      }

      const audioTracks = displayStream.getAudioTracks();
      if (audioTracks.length === 0) {
        setMicDiagError("Select Tab/System Audio or toggle Audio: System + Mic");
        return;
      }

      const audioOnly = new MediaStream(audioTracks);
      audioStreamRef.current = audioOnly;
      isListeningRef.current = true;
      setIsListening(true);
      setListenMode("tab");
      setMonitorAudio(true);
      setMicDiagError(null);
      attachAudioMeter(audioOnly, false, false, false);
    } catch (err) {
      console.warn("[Crackpilot Audio] System / Loopback audio capture cancelled:", err);
    }
  }, [attachAudioMeter, stopAudioListening, stopScreenStream]);

  // Dual Two-Laptop / Mobile Call Capture: mixes System Loopback (Zoom/Meet/Teams on Laptop A)
  // + Physical Microphone (Laptop B / Mobile B external speaker audio) with zero feedback echo.
  const startCallAndMicAudio = useCallback(async () => {
    if (!isEngineRunningRef.current || !isConnectedRef.current) {
      return;
    }
    stopAudioListening();
    recognitionWorkingRef.current = false;

    const acquiredStreams: MediaStream[] = [];
    let hasLoopback = false;

    // 1) Try Electron/Browser System Loopback Audio (Zoom / Google Meet / Teams incoming call audio)
    try {
      let displayStream: MediaStream;
      try {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            suppressLocalAudioPlayback: false,
          } as MediaTrackConstraints,
        });
      } catch {
        displayStream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: true,
        });
      }
      if (!isEngineRunningRef.current) {
        displayStream.getTracks().forEach((t) => t.stop());
        return;
      }
      screenStreamRef.current = displayStream;
      setHasSharedScreen(true);
      const videoTrack = displayStream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => stopScreenStream();
      }
      if (hiddenVideoRef.current) {
        hiddenVideoRef.current.srcObject = displayStream;
        await hiddenVideoRef.current.play().catch(() => {});
      }
      const sysAudioTracks = displayStream.getAudioTracks();
      if (sysAudioTracks.length > 0) {
        acquiredStreams.push(new MediaStream(sysAudioTracks));
        hasLoopback = true;
      }
    } catch (err) {
      console.warn("[Crackpilot Audio] Loopback display capture unavailable, continuing with mic:", err);
    }

    // 2) Also attach Physical Microphone with echoCancellation + noiseSuppression + autoGainControl
    // so speaker bleed never echoes or phase-cancels against system loopback audio
    let micStreamAcquired: MediaStream | null = null;
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      if (!isEngineRunningRef.current) {
        micStream.getTracks().forEach((t) => t.stop());
        acquiredStreams.forEach((s) => s.getTracks().forEach((t) => t.stop()));
        return;
      }
      void refreshAudioInputDevices();
      micStreamAcquired = micStream;
      acquiredStreams.push(micStream);
      setMicDiagError(null);
    } catch (err) {
      console.warn("[Crackpilot Audio] Mic capture unavailable in dual mode:", err);
      if (!hasLoopback) {
        const errName = err instanceof Error ? err.name : "";
        setMicDiagError(
          errName === "NotAllowedError" ? "Mic Permission Denied" : "Audio Capture Unavailable"
        );
      }
    }

    if (acquiredStreams.length === 0) {
      return;
    }

    audioStreamRef.current = acquiredStreams[0];
    extraAudioStreamsRef.current = acquiredStreams.slice(1);
    isListeningRef.current = true;
    setIsListening(true);
    setListenMode(hasLoopback ? "tab" : "mic");
    setMonitorAudio(true);

    attachAudioMeter(
      acquiredStreams.length > 1 ? acquiredStreams : acquiredStreams[0],
      false,
      false,
      true,
      micStreamAcquired
    );
  }, [
    attachAudioMeter,
    refreshAudioInputDevices,
    stopAudioListening,
    stopScreenStream,
  ]);

  const startSelectedAudioSource = useCallback(
    async (sourceId: string) => {
      if (sourceId === "call-both") {
        await startCallAndMicAudio();
      } else if (sourceId === "system-loopback") {
        await startTabSystemAudio();
      } else if (sourceId === "mic-only") {
        await startMicrophoneAudio();
      } else {
        await startMicrophoneAudio(sourceId);
      }
    },
    [startCallAndMicAudio, startMicrophoneAudio, startTabSystemAudio]
  );

  const ensureScreenStream = useCallback(async (): Promise<HTMLVideoElement> => {
    if (
      screenStreamRef.current &&
      screenStreamRef.current.getVideoTracks().some((t) => t.readyState === "live") &&
      hiddenVideoRef.current
    ) {
      return hiddenVideoRef.current;
    }

    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    });

    screenStreamRef.current = displayStream;
    setHasSharedScreen(true);

    const videoTrack = displayStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.onended = () => stopScreenStream();
    }

    const audioTracks = displayStream.getAudioTracks();
    if (
      audioTracks.length > 0 &&
      isEngineRunningRef.current &&
      !isListeningRef.current
    ) {
      const audioOnly = new MediaStream(audioTracks);
      audioStreamRef.current = audioOnly;
      isListeningRef.current = true;
      setIsListening(true);
      setListenMode("tab");
      attachAudioMeter(audioOnly, false);
    }

    const videoEl = hiddenVideoRef.current;
    if (!videoEl) throw new Error("Video preview element unavailable.");
    videoEl.srcObject = displayStream;
    await videoEl.play();
    await new Promise((r) => setTimeout(r, 250));
    return videoEl;
  }, [attachAudioMeter, stopScreenStream]);

  const snapshotVideoFrame = (videoEl: HTMLVideoElement): string | null => {
    if (!videoEl.videoWidth || !videoEl.videoHeight) return null;
    const canvas = document.createElement("canvas");
    const maxWidth = 1280;
    const scale = Math.min(1, maxWidth / videoEl.videoWidth);
    canvas.width = Math.round(videoEl.videoWidth * scale);
    canvas.height = Math.round(videoEl.videoHeight * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8).split(",")[1] || null;
  };

  // Capture (Alt+S) or Mobile Companion Screen Tap
  const handleCaptureScreen = useCallback(
    async (captureSource: "alt_s" | "mobile_companion" = "alt_s") => {
      if (captureLimit <= 0) {
        setQaList((prev) => [
          {
            id: `quota-c0-${Date.now()}`,
            question: "[Screen Capture (Alt+S)]",
            answer:
              "Screen capture is disabled (0 capture quota) on your plan. Contact Admin to add captures.",
            timestamp: formatNow(),
            engine: "quota",
            isStreaming: false,
            isError: true,
          },
          ...prev,
        ]);
        return;
      }
      if (capturesUsed >= captureLimit) {
        if (tokenStateRef.current?.quota?.isAgentDemo) {
          setQuotaBlockedReason(
            "Demo capture limit (10/10) reached"
          );
        } else {
          setQaList((prev) => [
            {
              id: `quota-cmax-${Date.now()}`,
              question: "[Screen Capture (Alt+S)]",
              answer: `Screen capture limit (${capturesUsed}/${captureLimit}) reached. Ask Admin to add more captures.`,
              timestamp: formatNow(),
              engine: "quota",
              isStreaming: false,
              isError: true,
            },
            ...prev,
          ]);
        }
        return;
      }
      if (
        quotaBlockedReasonRef.current ||
        !isConnectedRef.current ||
        glitchActiveRef.current
      ) {
        return;
      }

      try {
        const videoEl = await ensureScreenStream();
        const imageBase64 = snapshotVideoFrame(videoEl);
        if (!imageBase64) {
          throw new Error("Screen frame not ready yet. Please try Alt+S again.");
        }

        setCapturesUsed((c) => Math.min(captureLimit, c + 1));

        const cur = profileRef.current;
        const isDsa = Boolean(cur.dsaModeEnabled);
        const qaId = `cap-${Date.now()}`;
        setQaList((prev) => [
          {
            id: qaId,
            timestamp: formatNow(),
            question: isDsa
              ? captureSource === "mobile_companion"
                ? `Mobile Companion Screen Tap — Parsing DSA / OA Problem (${normalizeProgrammingLanguage(cur.preferredLanguage)})`
                : `Screen Capture (Alt+S) — Parsing DSA / OA Problem (${normalizeProgrammingLanguage(cur.preferredLanguage)})`
              : "Screen Capture (Alt+S) — Reading Question & Chat Box",
            answer: "",
            engine: isDsa ? "DSA Vision" : "Vision",
            isStreaming: true,
          },
          ...prev,
        ]);
        if (!isAtTopRef.current) {
          setHasUnseenLatest(true);
        }

        await streamAnswerFromEndpoint(qaId, "/api/analyze-screen", {
          token: tokenStateRef.current?.token,
          imageBase64,
          mimeType: "image/jpeg",
          role: cur.role,
          answerLanguage: cur.answerLanguage,
          answerStyle: normalizeAnswerStyle(cur.answerStyle),
          dsaModeEnabled: isDsa,
          preferredLanguage: normalizeProgrammingLanguage(cur.preferredLanguage),
          source: captureSource,
        });
      } catch (err) {
        console.warn("[Crackpilot Overlay] Screen capture cancelled:", err);
      }
    },
    [captureLimit, capturesUsed, ensureScreenStream, maxPrompts, streamAnswerFromEndpoint]
  );

  // Video (Alt+V): 4s / 6s / 8s / 10s multi-frame page question scan
  const handleVideoPageScan = useCallback(async () => {
    if (!isConnectedRef.current || glitchActiveRef.current) {
      return;
    }
    if (videoScanTimerRef.current !== null) return;

    const duration = videoDurationRef.current;

    try {
      const videoEl = await ensureScreenStream();
      capturedVideoFramesRef.current = [];
      setVideoScanCountdown(duration);

      const firstFrame = snapshotVideoFrame(videoEl);
      if (firstFrame) {
        capturedVideoFramesRef.current.push(firstFrame);
      }

      const frameGapMs = duration <= 4 ? 1000 : duration <= 6 ? 1100 : 1350;
      videoFrameIntervalRef.current = window.setInterval(() => {
        if (capturedVideoFramesRef.current.length >= 8) return;
        const frame = snapshotVideoFrame(videoEl);
        if (frame) {
          capturedVideoFramesRef.current.push(frame);
        }
      }, frameGapMs);

      let remaining = duration;
      videoScanTimerRef.current = window.setInterval(() => {
        remaining -= 1;
        setVideoScanCountdown(remaining);

        if (remaining <= 0) {
          if (videoScanTimerRef.current !== null) {
            window.clearInterval(videoScanTimerRef.current);
            videoScanTimerRef.current = null;
          }
          if (videoFrameIntervalRef.current !== null) {
            window.clearInterval(videoFrameIntervalRef.current);
            videoFrameIntervalRef.current = null;
          }

          const lastFrame = snapshotVideoFrame(videoEl);
          if (lastFrame && capturedVideoFramesRef.current.length < 8) {
            capturedVideoFramesRef.current.push(lastFrame);
          }

          const framesToSend = capturedVideoFramesRef.current.splice(0);

          if (framesToSend.length === 0) {
            return;
          }

          setCapturesUsed((c) => Math.min(captureLimit, c + 1));

          const qaId = `vid-${Date.now()}`;
          setQaList((prev) => [
            {
              id: qaId,
              timestamp: formatNow(),
              question: `Video Page Scan (${duration}s · ${framesToSend.length} frames) — All Page Questions`,
              answer: "",
              engine: "Video AI",
              isStreaming: true,
            },
            ...prev,
          ]);
          if (!isAtTopRef.current) {
            setHasUnseenLatest(true);
          }

          void streamAnswerFromEndpoint(qaId, "/api/analyze-video", {
            token: tokenStateRef.current?.token,
            frames: framesToSend,
            mimeType: "image/jpeg",
            durationSec: duration,
            role: profileRef.current.role,
            answerLanguage: profileRef.current.answerLanguage,
            answerStyle: normalizeAnswerStyle(profileRef.current.answerStyle),
            dsaModeEnabled: Boolean(profileRef.current.dsaModeEnabled),
            preferredLanguage: normalizeProgrammingLanguage(
              profileRef.current.preferredLanguage
            ),
          });
        }
      }, 1000);
    } catch (err) {
      setVideoScanCountdown(0);
      console.warn("[Crackpilot Overlay] Video page scan cancelled:", err);
    }
  }, [captureLimit, ensureScreenStream, maxPrompts, streamAnswerFromEndpoint]);

  // Fast (Alt+X)
  const handleFastTrigger = useCallback(async () => {
    if (!isConnectedRef.current || glitchActiveRef.current) {
      return;
    }

    if (
      transcriptAccRef.current.hasContent() ||
      currentUtteranceBufferRef.current ||
      liveTranscriptRef.current ||
      interimTextRef.current ||
      speechPcmRef.current.length > 0
    ) {
      handleAnswerNow(true);
      return;
    }

    if (questionInput.trim()) {
      const text = questionInput.trim();
      setQuestionInput("");
      await submitTurn(text, "manual", { fastMode: true });
      return;
    }

    const lastRealQa = qaListRef.current.find((q) => q.id !== "system-init");
    if (lastRealQa && !isListeningRef.current) {
      await submitTurn(lastRealQa.question, "manual", { fastMode: true });
      return;
    }

    if (!isListeningRef.current) {
      await startSelectedAudioSource(selectedAudioInputRef.current);
    }
  }, [
    handleAnswerNow,
    questionInput,
    startSelectedAudioSource,
    submitTurn,
  ]);

  // Reconnect (Alt+R) / Sync Quota — upgrade any legacy 5-limit quota to 100 & pull latest live deployment cleanly
  const handleReconnect = useCallback(async () => {
    if (glitchTimerRef.current !== null) {
      window.clearInterval(glitchTimerRef.current);
      glitchTimerRef.current = null;
    }
    setGlitchCountdown(0);
    setIsReconnecting(true);

    try {
      if (tokenStateRef.current?.token) {
        const elapsed = unsyncedSecondsRef.current;
        unsyncedSecondsRef.current = 0;
        if (elapsed > 0) {
          await syncTokenElapsedSeconds(tokenStateRef.current.token, elapsed).catch(
            () => {}
          );
        }
        const refreshed = await fetchTokenQuota(tokenStateRef.current.token).catch(
          () => null
        );
        if (refreshed?.ok) {
          applyQuotaSnapshot(refreshed.quota);
        }
      }
      resetBackendHealthCache();
      setLiveApiError(null);
      if (window.crackpilotDesktop?.reloadLiveApp) {
        await window.crackpilotDesktop.reloadLiveApp();
        return;
      }
      window.location.reload();
    } catch (err) {
      console.error("[Crackpilot Overlay] Reconnect reload failed:", err);
      window.location.reload();
    } finally {
      setIsReconnecting(false);
    }
  }, [activeSessionToken?.quota?.isAgentDemo, applyQuotaSnapshot, promptsUsed]);

  // Glitch (4s / 6s / 8s / 10s)
  const handleGlitchTrigger = useCallback(() => {
    if (glitchTimerRef.current !== null) {
      window.clearInterval(glitchTimerRef.current);
      glitchTimerRef.current = null;
    }

    const secs = glitchDurationRef.current;
    for (const ctrl of activeControllersRef.current) {
      ctrl.abort();
    }
    activeControllersRef.current.clear();
    abortRef.current = null;
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }

    setGlitchCountdown(secs);

    let left = secs;
    glitchTimerRef.current = window.setInterval(() => {
      left -= 1;
      setGlitchCountdown(left);

      if (left <= 0) {
        if (glitchTimerRef.current !== null) {
          window.clearInterval(glitchTimerRef.current);
          glitchTimerRef.current = null;
        }
        setIsConnected(true);
        void connectEventStream();
      }
    }, 1000);
  }, [connectEventStream]);

  // Cleanly pause/stop active session & freeze timer (used by Stop button, Minimize, Hide, and OS minimize)
  const pauseEngineSession = useCallback(
    (_notice?: string) => {
      isEngineRunningRef.current = false;
      setIsEngineRunning(false);
      flushElapsedSeconds();
      persistActiveSessionRecord({
        forcePersist: true,
        status: "completed",
        resetAfter: true,
      });

      if (glitchTimerRef.current !== null) {
        window.clearInterval(glitchTimerRef.current);
        glitchTimerRef.current = null;
      }
      if (videoScanTimerRef.current !== null) {
        window.clearInterval(videoScanTimerRef.current);
        videoScanTimerRef.current = null;
      }
      if (videoFrameIntervalRef.current !== null) {
        window.clearInterval(videoFrameIntervalRef.current);
        videoFrameIntervalRef.current = null;
      }
      setGlitchCountdown(0);
      setVideoScanCountdown(0);

      stopAudioListening();

      if (sseRef.current) {
        sseRef.current.close();
        sseRef.current = null;
      }
      for (const ctrl of activeControllersRef.current) {
        ctrl.abort();
      }
      activeControllersRef.current.clear();
      abortRef.current = null;
      setQaList((prev) =>
        prev.map((q) => {
          if (q.id === "system-init") {
            return {
              ...q,
              question: "Session Paused",
              answer:
                "Timer is stopped. Click Start below to resume your session and capture interviewer audio.",
              engine: "Paused",
              isStreaming: false,
            };
          }
          return q.isStreaming ? { ...q, isStreaming: false } : q;
        })
      );
    },
    [flushElapsedSeconds, persistActiveSessionRecord, stopAudioListening]
  );

  pauseSessionAndTimerRef.current = pauseEngineSession;

  // Master Start / Stop Toggle: starts or cleanly pauses timer, audio capture, live stream, shortcuts, and AI processing
  const handleToggleEngineStartStop = useCallback(async () => {
    if (isEngineRunningRef.current) {
      pauseEngineSession();
      return;
    }

    if (!tokenStateRef.current?.quota?.isAgentDemo) {
      if (tokenStateRef.current?.token) {
        void fetchTokenQuota(tokenStateRef.current.token).then((res) => {
          if (res.ok) applyQuotaSnapshot(res.quota);
        });
      }
    }

    if (quotaBlockedReasonRef.current) {
      return;
    }

    // Start session & countdown timer immediately
    ensureActiveSessionRecord();
    sessionSegmentStartedAtRef.current = Date.now();
    isEngineRunningRef.current = true;
    setIsEngineRunning(true);
    setIsConnected(true);
    persistActiveSessionRecord({ forcePersist: true, status: "active" });
    setQaList((prev) =>
      prev.map((q) =>
        q.id === "system-init"
          ? {
              ...q,
              question: "Session Active — Listening for Questions",
              answer:
                "Timer running and audio capture active. Spoken questions appear live in Q and stream answers in A automatically.",
              engine: "Live",
            }
          : q
      )
    );

    // Start SSE stream, AI Lambda pre-warm, and audio capture IN PARALLEL
    void fetch(apiUrl("/api/incoming-question"), {
      method: "GET",
      cache: "no-store",
    }).catch(() => {});
    void connectEventStream(false).catch((err) => {
      console.error("[Crackpilot Overlay] Start stream failed:", err);
    });

    if (isEngineRunningRef.current && !isListeningRef.current) {
      dgAudioFramesSentRef.current = 0;
      audioCapturedFramesRef.current = 0;
      setAudioSilenceWarning(null);
      if (audioZeroFrameWatchdogRef.current !== null) {
        window.clearTimeout(audioZeroFrameWatchdogRef.current);
      }
      audioZeroFrameWatchdogRef.current = window.setTimeout(() => {
        const wsNeedsFrames =
          dgWsActiveRef.current && dgAudioFramesSentRef.current === 0;
        const noAudioAtAll =
          dgAudioFramesSentRef.current === 0 &&
          audioCapturedFramesRef.current === 0;
        if (
          isEngineRunningRef.current &&
          (wsNeedsFrames || noAudioAtAll) &&
          !recognitionWorkingRef.current
        ) {
          setAudioSilenceWarning(
            "No audio frames reached Deepgram in 3s — speak clearly, check Mic permission, or switch Audio mode."
          );
        }
      }, 3000);
      await startSelectedAudioSource(selectedAudioInputRef.current);
    }
  }, [
    applyQuotaSnapshot,
    connectEventStream,
    ensureActiveSessionRecord,
    pauseEngineSession,
    persistActiveSessionRecord,
    promptsUsed,
    startSelectedAudioSource,
  ]);

  // Disconnect (Disconnect button, Cross × icon, or Alt+D) — strictly reset auth state & return to Authenticate Crackpilot screen
  const handleDisconnect = useCallback(() => {
    pauseEngineSession("Session Disconnected.");
    persistActiveSessionRecord();
    activeSessionRecordRef.current = null;
    lastTurnAnsweredAtRef.current = 0;
    stopScreenStream();
    if (sseRef.current) {
      sseRef.current.close();
      sseRef.current = null;
    }
    flushElapsedSeconds();
    clearOverlayAuthStorage();
    setIsConnected(false);
    setIsAuthenticated(false);
    setActiveSessionToken(null);
    tokenStateRef.current = null;
    sessionActiveRef.current = false;
    setTokenInput("");
    setAuthError(null);
    setShowLiveQaBench(false);
    setShowContextPanel(false);
    onTokenChange(null);
    void stopLiveSession();
  }, [
    flushElapsedSeconds,
    onTokenChange,
    pauseEngineSession,
    persistActiveSessionRecord,
    stopScreenStream,
  ]);

  disconnectSessionRef.current = handleDisconnect;

  // Pause timer on minimize/hide AND strictly wipe auth state on beforeunload / window close
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden && isEngineRunningRef.current) {
        pauseEngineSession(
          "Window minimized — timer paused. Click Start to resume."
        );
      }
    };
    const onBeforeUnload = () => {
      flushElapsedSeconds();
      persistActiveSessionRecord({
        forcePersist: true,
        status: "completed",
        resetAfter: true,
      });
      clearOverlayAuthStorage();
      setIsAuthenticated(false);
      setActiveSessionToken(null);
      tokenStateRef.current = null;
      sessionActiveRef.current = false;
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("beforeunload", onBeforeUnload);

    const unsubMin = window.crackpilotDesktop?.onWindowMinimized?.(() => {
      if (isEngineRunningRef.current) {
        pauseEngineSession(
          "Minimized — session and timer paused. Click Start to resume."
        );
      }
    });
    const unsubClose = window.crackpilotDesktop?.onWindowClosing?.(() => {
      disconnectSessionRef.current();
    });

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeunload", onBeforeUnload);
      unsubMin?.();
      unsubClose?.();
    };
  }, [flushElapsedSeconds, pauseEngineSession]);

  const handleToggleBehindMode = useCallback(() => {
    const bridge = window.crackpilotDesktop;
    if (bridge?.isElectron && bridge.toggleBehindMode) {
      void bridge
        .toggleBehindMode()
        .then((nextState) => {
          setIsBehindMode(Boolean(nextState));
        })
        .catch((err) => {
          console.error("[Crackpilot Overlay] toggleBehindMode IPC failed:", err);
        });
      return;
    }

    // Graceful web preview fallback outside Electron
    setIsBehindMode((prev) => !prev);
  }, []);

  // Sync Behind (Alt+M) state from Electron globalShortcut IPC events
  useEffect(() => {
    const bridge = window.crackpilotDesktop;
    if (!bridge?.isElectron) return;
    if (bridge.getBehindMode) {
      void bridge
        .getBehindMode()
        .then((enabled) => setIsBehindMode(Boolean(enabled)))
        .catch(() => {});
    }
    const unsubBehind = bridge.onBehindModeChanged?.((enabled) => {
      setIsBehindMode(Boolean(enabled));
    });
    const unsubAnswerNow = bridge.onAnswerNow?.(() => {
      handleInstantAnswerNow();
    });
    return () => {
      unsubBehind?.();
      unsubAnswerNow?.();
    };
  }, [handleInstantAnswerNow]);

  const handleFontIncreaseCycle = useCallback(() => {
    setFontSizePx((prev) => (prev >= 26 ? 12 : prev + 2));
  }, []);

  const handleToggleAutoScroll = useCallback((forceOn?: boolean) => {
    setAutoScroll((prev) => {
      const next = typeof forceOn === "boolean" ? forceOn : !prev;
      if (next && feedRef.current) {
        feedRef.current.scrollTo({
          top: 0,
          behavior: "smooth",
        });
        isAtTopRef.current = true;
        setShowJumpToTop(false);
        setHasUnseenLatest(false);
      }
      return next;
    });
  }, []);

  // All keyboard shortcuts active when session is live (AI triggers gated by Start/Stop toggle)
  useEffect(() => {
    if (!isSessionLive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();

      if (e.ctrlKey && !e.altKey && key === "t") {
        e.preventDefault();
        handleToggleAutoScroll(true);
        return;
      }

      if (!e.altKey) return;

      // === TEMPORARILY COMMENTED OUT: Alt+H shortcut (uncomment when requested) ===
      // if (key === "h") {
      //   e.preventDefault();
      //   if (window.crackpilotDesktop?.isElectron) {
      //     void window.crackpilotDesktop.hideWindow();
      //   } else {
      //     setIsHidden((h) => !h);
      //   }
      //   return;
      // }
      // ============================================================================

      if (key === "m" && !window.crackpilotDesktop?.isElectron) {
        e.preventDefault();
        handleToggleBehindMode();
        return;
      }

      if (key === "f") {
        e.preventDefault();
        handleFontIncreaseCycle();
        return;
      }

      if (key === "d") {
        e.preventDefault();
        handleDisconnect();
        return;
      }

      if (!isEngineRunningRef.current) {
        if (
          key === "a" ||
          key === "x" ||
          key === "s" ||
          key === "v" ||
          key === "r" ||
          key === "t"
        ) {
          e.preventDefault();
        }
        return;
      }

      if (key === "a" && !window.crackpilotDesktop?.isElectron) {
        e.preventDefault();
        handleInstantAnswerNow();
      } else if (key === "t") {
        e.preventDefault();
        handleToggleAutoScroll();
      } else if (key === "x") {
        e.preventDefault();
        void handleFastTrigger();
      } else if (key === "s") {
        e.preventDefault();
        void handleCaptureScreen();
      } else if (key === "v") {
        e.preventDefault();
        void handleVideoPageScan();
      } else if (key === "r") {
        e.preventDefault();
        void handleReconnect();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    isSessionLive,
    handleCaptureScreen,
    handleDisconnect,
    handleFastTrigger,
    handleFontIncreaseCycle,
    handleInstantAnswerNow,
    handleReconnect,
    handleToggleAutoScroll,
    handleToggleBehindMode,
    handleVideoPageScan,
  ]);

  useEffect(() => {
    return () => {
      stopAudioListening();
      stopScreenStream();
      sseRef.current?.close();
      for (const ctrl of activeControllersRef.current) {
        ctrl.abort();
      }
      activeControllersRef.current.clear();
      abortRef.current = null;
      if (glitchTimerRef.current !== null) {
        window.clearInterval(glitchTimerRef.current);
      }
      window.speechSynthesis?.cancel();
    };
  }, [stopAudioListening, stopScreenStream]);

  const handleCopyCard = useCallback((item: QAItem) => {
    try {
      const content =
        item.id === "system-init"
          ? `${item.question}\n${item.answer}`
          : item.answer || item.question;
      void navigator.clipboard.writeText(content).then(() => {
        setCopiedId(item.id);
        window.setTimeout(() => {
          setCopiedId((cur) => (cur === item.id ? null : cur));
        }, 1500);
      });
    } catch {
      // Ignore clipboard failures in restricted iframes
    }
  }, []);

  const handleSpeakCard = useCallback((item: QAItem) => {
    try {
      if (!("speechSynthesis" in window) || !item.answer) return;
      setSpeakingId((prevId) => {
        if (prevId === item.id) {
          window.speechSynthesis.cancel();
          return null;
        }
        window.speechSynthesis.cancel();
        const plain = cleanHumanResponse(item.answer)
          .replace(/```[\s\S]*?```/g, "")
          .replace(/\*\*/g, "")
          .replace(/\*/g, "")
          .replace(/[`]/g, "")
          .trim();
        const utter = new SpeechSynthesisUtterance(plain);
        utter.lang =
          profileRef.current.answerLanguage === "Hindi" ? "hi-IN" : "en-IN";
        utter.rate = 1.05;
        utter.onend = () => setSpeakingId(null);
        utter.onerror = () => setSpeakingId(null);
        window.speechSynthesis.speak(utter);
        return item.id;
      });
    } catch {
      setSpeakingId(null);
    }
  }, []);

  const handleSendSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = questionInput.trim();
    if (!text) {
      // Allow clicking Send / pressing Enter to immediately lock in & answer an accumulating live question
      if (
        transcriptAccRef.current.hasContent() ||
        liveTranscriptRef.current ||
        interimTextRef.current ||
        speechPcmRef.current.length > 0
      ) {
        handleAnswerNow(false);
      }
      return;
    }
    setQuestionInput("");
    void submitTurn(text, "manual", { allowWhenPaused: true });
  };

  const updateInlineProfile = (patch: Partial<TargetProfile>) => {
    const next = { ...profile, ...patch };
    onProfileChange(next);
    void saveTargetProfile(next);
  };

  const questionFontPx = Math.min(30, fontSizePx + 1);

  // Hidden state (only allowed after authentication; never hide the Authenticate Crackpilot screen)
  if (isHidden && isSessionLive) {
    return (
      <div className="min-h-screen bg-[#070c16] flex items-end justify-end p-5">
        <button
          type="button"
          onClick={() => setIsHidden(false)}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700/70 bg-[#0d1424]/90 px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors cursor-pointer"
        >
          <Eye className="h-3.5 w-3.5 text-sky-400" />
          <span>Show Crackpilot (Alt+H)</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`h-screen w-screen overflow-hidden flex items-center justify-center ${
        desktopMode
          ? "bg-transparent p-0"
          : "bg-gradient-to-br from-[#0a1322] via-[#13263f] to-[#0b1526] p-2 sm:p-4"
      } ${isResizing ? "select-none cursor-ew-resize" : ""}`}
    >
      <video ref={hiddenVideoRef} className="hidden" muted playsInline />

      {/* Rock-Solid Viewport-Locked Overlay Window */}
      <div
        style={
          desktopMode || isMaximized
            ? undefined
            : { width: `min(100%, ${hudWidthPx}px)` }
        }
        className={`relative flex flex-col overflow-hidden rounded-xl border ${
          isBehindMode ? "border-[#b4f416]/60" : "border-slate-500/35"
        } shadow-2xl transition-colors ${
          desktopMode ? "" : "backdrop-blur-md"
        } ${DEFAULT_OVERLAY_BG} ${
          desktopMode
            ? "h-full w-full"
            : isMaximized
              ? "h-full w-full"
              : isCompact
                ? "h-[460px] max-h-full"
                : "h-full max-h-[860px]"
        }`}
      >
        {/* Left & Right Drag-to-Resize Width Handles */}
        {!desktopMode && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize window width from left edge"
              onMouseDown={(e) => startWidthResize("left", e.clientX)}
              title="Drag to adjust width"
              className="absolute inset-y-0 left-0 z-20 w-2 cursor-ew-resize hover:bg-sky-400/25 transition-colors"
            />
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize window width from right edge"
              onMouseDown={(e) => startWidthResize("right", e.clientX)}
              title="Drag to adjust width"
              className="absolute inset-y-0 right-0 z-20 w-2 cursor-ew-resize hover:bg-sky-400/25 transition-colors"
            />
          </>
        )}

        {/* Fixed-Height Top Header (shrink-0 h-11, never wraps or clips version badge) */}
        <header className="relative z-30 flex h-11 shrink-0 items-center justify-between gap-2 whitespace-nowrap border-b border-slate-700/60 bg-[#0d1220]/95 px-3">
          {/* Left Brand + Version Pill + Drag Zone */}
          <div className="app-drag flex h-full items-center gap-1.5 pl-1 shrink-0">
            <span className="flex h-5 w-5 items-center justify-center rounded bg-[#c6f527] text-[11px] font-extrabold text-[#050709] shrink-0">
              C
            </span>
            <span className="text-xs font-semibold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
              Crackpilot
            </span>
            <span className="inline-flex items-center gap-1 rounded bg-slate-800/90 border border-slate-700/70 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#b4f416] whitespace-nowrap shrink-0">
              <span>v{overlayDisplayVersion}</span>
              <span className="hidden min-[560px]:inline text-slate-500">•</span>
              <span className="hidden min-[560px]:inline text-emerald-300 font-normal">live</span>
            </span>
            {profile.dsaModeEnabled && (
              <span className="hidden sm:inline-flex items-center gap-1 rounded border border-[#b4f416]/50 bg-[#b4f416]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#b4f416] whitespace-nowrap shrink-0">
                <Code2 className="h-3 w-3" />
                <span>
                  DSA · {normalizeProgrammingLanguage(profile.preferredLanguage)}
                </span>
              </span>
            )}
          </div>

          {/* Center: Classic "..." Handle + Live A/B Engine Toggle (Siblings outside app-drag) */}
          <div className="app-no-drag relative z-30 flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowContextPanel((v) => !v)}
              title="Width, Server URL, Target Profile & Quick Test Settings"
              className={`app-no-drag hidden min-[560px]:inline-flex rounded-md px-2 py-1 transition-colors cursor-pointer shrink-0 ${
                showContextPanel
                  ? "bg-slate-700/80 text-sky-300"
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              }`}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {isSessionLive && (
              <button
                type="button"
                onClick={() => setShowLiveQaBench((v) => !v)}
                title="Dual-Pipeline Ultra-Low-Latency Live Audio Q&A (Deepgram+Groq vs Gemini Live)"
                className={`app-no-drag inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  showLiveQaBench
                    ? "border-[#c6f527]/60 bg-[#1a2610] text-[#c6f527]"
                    : "border-slate-700/80 bg-slate-800/70 text-slate-300 hover:text-white"
                }`}
              >
                <Zap className="h-3 w-3 text-[#c6f527] shrink-0" />
                <span>Live A/B</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowDiagnosticsPanel((v) => !v)}
              title="Open Pipeline & Latency Inspector (Audio, Deepgram STT, Domain, Groq/Gemini)"
              className={`app-no-drag inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                showDiagnosticsPanel
                  ? "border-[#c6f527]/60 bg-[#1a2610] text-[#c6f527]"
                  : "border-slate-700/80 bg-slate-800/70 text-slate-300 hover:text-white"
              }`}
            >
              <Activity className="h-3 w-3 text-[#c6f527] shrink-0" />
              <span className="hidden min-[560px]:inline">Diagnostics</span>
            </button>
          </div>

          {/* Right Drag Spacer */}
          <div className="app-drag flex-1 h-full" />

          {/* Right: Float on Top (PiP) + Window Controls (— □ ×) — Sibling outside app-drag */}
          <div className="app-no-drag relative z-30 flex items-center gap-1 shrink-0 text-slate-400">
            {!desktopMode && (
              <button
                type="button"
                onClick={() => void handlePopOutFloatingWindow()}
                title="Float Always On Top Across Tabs"
                className="app-no-drag rounded p-1.5 hover:bg-slate-800 hover:text-sky-300 transition-colors cursor-pointer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={handleMinimizeWindow}
              title="Minimize window & pause timer"
              className="app-no-drag rounded p-1.5 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToggleMaximize}
              title="Maximize / Restore"
              className="app-no-drag rounded p-1.5 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
            >
              <Square className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={handleCloseAndDisconnect}
              title="Close & Disconnect Session"
              className="app-no-drag rounded p-1.5 hover:bg-rose-500/80 hover:text-white transition-colors cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </header>

        {/* Collapsible "..." Settings Drawer */}
        {showContextPanel && (
          <div className="shrink-0 border-b border-slate-700/70 bg-[#0d1424]/95 px-4 py-3 text-xs text-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-medium text-slate-400">
                  Width: <strong className="text-sky-300">{hudWidthPx}px</strong>
                </span>
                <input
                  type="range"
                  min={480}
                  max={1400}
                  step={20}
                  value={hudWidthPx}
                  onChange={(e) => {
                    setIsMaximized(false);
                    setHudWidthPx(Number(e.target.value));
                  }}
                  className="w-36 accent-sky-400 cursor-pointer"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={profile.answerLanguage}
                  onChange={(e) =>
                    updateInlineProfile({
                      answerLanguage: e.target.value as AnswerLanguage,
                    })
                  }
                  className="rounded-md border border-slate-700 bg-[#131d33] px-2.5 py-1 text-xs text-slate-100"
                >
                  <option value="English">English</option>
                  <option value="Hinglish">Hinglish</option>
                  <option value="Hindi">हिन्दी (Hindi)</option>
                </select>

                <select
                  value={normalizeAnswerStyle(profile.answerStyle)}
                  onChange={(e) =>
                    updateInlineProfile({
                      answerStyle: e.target.value as AnswerStyle,
                    })
                  }
                  className="rounded-md border border-slate-700 bg-[#131d33] px-2.5 py-1 text-xs text-slate-100"
                >
                  {ANSWER_STYLES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() =>
                    updateInlineProfile({
                      dsaModeEnabled: !profile.dsaModeEnabled,
                      preferredLanguage: normalizeProgrammingLanguage(
                        profile.preferredLanguage
                      ),
                    })
                  }
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    profile.dsaModeEnabled
                      ? "border-[#b4f416]/60 bg-[#b4f416]/15 text-[#b4f416]"
                      : "border-slate-700 bg-[#131d33] text-slate-300 hover:text-white"
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  <span>DSA: {profile.dsaModeEnabled ? "ON" : "OFF"}</span>
                </button>

                {profile.dsaModeEnabled && (
                  <select
                    value={normalizeProgrammingLanguage(profile.preferredLanguage)}
                    onChange={(e) =>
                      updateInlineProfile({
                        preferredLanguage: e.target.value as ProgrammingLanguage,
                      })
                    }
                    className="rounded-md border border-[#b4f416]/45 bg-[#131d33] px-2 py-1 text-xs font-semibold text-[#b4f416]"
                  >
                    {PROGRAMMING_LANGUAGES.map((lang) => (
                      <option key={lang} value={lang}>
                        {lang}
                      </option>
                    ))}
                  </select>
                )}

                <button
                  type="button"
                  onClick={onGoDashboard}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-sky-300 hover:bg-slate-700 cursor-pointer"
                >
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  <span>Dashboard</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                Target Role: <strong className="text-slate-200">{profile.role}</strong> ·{" "}
                Resume:{" "}
                <strong className={profile.resumeText ? "text-emerald-400" : "text-amber-300"}>
                  {profile.resumeText ? profile.resumeFileName || "Loaded" : "Not uploaded"}
                </strong>{" "}
                · JD:{" "}
                <strong className={profile.jdText ? "text-emerald-400" : "text-amber-300"}>
                  {profile.jdText ? profile.jdFileName || "Loaded" : "Not uploaded"}
                </strong>
              </span>
            </div>

            {desktopMode && (
              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-2.5">
                <span className="text-[11px] font-medium text-slate-400 shrink-0">
                  AI Server URL:
                </span>
                <input
                  type="text"
                  value={backendUrlInput}
                  onChange={(e) => setBackendUrlInput(e.target.value)}
                  placeholder="http://localhost:3000 or https://your-api.com (optional)"
                  className="flex-1 min-w-[200px] rounded-md border border-slate-700 bg-[#090e1a] px-2.5 py-1 font-mono text-[11px] text-sky-300 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    try {
                      const saved = setApiBaseUrl(backendUrlInput);
                      setBackendUrlInput(saved);
                      resetBackendHealthCache();
                      setBackendSaveNotice(
                        saved
                          ? `Saved backend: ${saved}`
                          : "Cleared — standalone local mode active."
                      );
                      void connectEventStream(true);
                      setTimeout(() => setBackendSaveNotice(null), 2500);
                    } catch (err) {
                      setBackendSaveNotice(
                        err instanceof Error ? err.message : "Invalid URL."
                      );
                    }
                  }}
                  className="rounded-md bg-[#c6f527] px-2.5 py-1 text-[11px] font-bold text-[#050709] hover:bg-[#b5e41c] cursor-pointer"
                >
                  Save URL
                </button>
                {backendSaveNotice && (
                  <span className="text-[11px] text-emerald-300">
                    {backendSaveNotice}
                  </span>
                )}
              </div>
            )}

            {isSessionLive && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <span className="text-[11px] text-slate-400 mr-1">
                  Quick Test:
                </span>
                {SAMPLE_INTERVIEW_QUESTIONS.map((q) => (
                  <button
                    key={q.label}
                    type="button"
                    onClick={() => {
                      setShowContextPanel(false);
                      void submitTurn(q.text, "manual");
                    }}
                    className="rounded border border-slate-700/80 bg-[#141f36] px-2 py-0.5 text-[11px] text-slate-200 hover:border-sky-400/60 hover:text-white transition-colors cursor-pointer"
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Dual-Pipeline Ultra-Low-Latency Live Audio Q&A Panel (Strictly gated behind authentication) */}
        {isSessionLive && showLiveQaBench && (
          <div className="shrink-0 max-h-[75vh] overflow-y-auto hud-scroll border-b border-slate-700/70 bg-[#080d17]/98 p-3">
            <LiveAudioQAEngine compact />
          </div>
        )}

        {/* Live Pipeline & Latency Inspector Panel (Audio -> Deepgram STT -> Question Filter -> Server -> LLM API) */}
        {showDiagnosticsPanel && (
          <PipelineDiagnosticsPanel
            audioDiag={audioDiag}
            traces={pipelineTraces}
            onClearTraces={() => setPipelineTraces([])}
            useSavedAnswers={useSavedAnswers}
            onToggleUseSavedAnswers={handleToggleUseSavedAnswers}
            onQuickTest={
              isSessionLive
                ? (qText) => {
                    void submitTurn(qText, "manual", { allowWhenPaused: true });
                  }
                : undefined
            }
          />
        )}

        {/* MANDATORY AUTHENTICATION GATE: Block main Q&A workspace and control bar until isAuthenticated === true */}
        {!isSessionLive ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <form
              onSubmit={handleVerifyToken}
              className="w-full max-w-md rounded-xl border border-slate-700/70 bg-[#0d1424]/95 p-6 space-y-5 shadow-2xl"
            >
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#c6f527]/15 border border-[#c6f527]/40 text-[#c6f527]">
                  <KeyRound className="h-5 w-5" />
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold text-white">
                      Authenticate Crackpilot
                    </h2>
                    <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-[#b4f416] whitespace-nowrap shrink-0">
                      <span>v{overlayDisplayVersion}</span>
                      <span className="text-slate-500">•</span>
                      <span className="text-emerald-300">live</span>
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">
                    Copy the Generated Token from Dashboard → Overview and paste
                    it below.
                  </p>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Session Token Key
                </label>
                <input
                  type="text"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="CP-XXXXXX-XXXXXX-XXXX"
                  className="w-full rounded-lg border border-slate-700 bg-[#090e1a] px-3.5 py-2.5 font-mono text-sm text-sky-300 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>

              {authError && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={verifyingToken}
                className="w-full rounded-lg bg-[#c6f527] px-4 py-2.5 text-sm font-bold text-[#050709] hover:bg-[#b5e41c] transition-colors cursor-pointer disabled:opacity-60"
              >
                {verifyingToken ? "Authenticating..." : "Authenticate Software"}
              </button>

              <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-xs">
                <span className="text-slate-400">Need a token?</span>
                <button
                  type="button"
                  onClick={onGoDashboard}
                  className="font-medium text-sky-400 hover:text-sky-300 cursor-pointer"
                >
                  Open Dashboard → Overview
                </button>
              </div>
            </form>
          </div>
        ) : (
          /* ACTIVE LIVE HUD OVERLAY — Opens directly after token auth (Timer PAUSED, Monitor OFF until Start) */
          <>
            {/* Isolated Middle Q&A Scroll Container (Zero Notification Banners + Zero Intermediate Listening Cards) */}
            <div className="relative flex-1 min-h-0 flex flex-col overflow-hidden">
              {showJumpToTop && (
                <button
                  type="button"
                  onClick={jumpToLatestTop}
                  className={`absolute top-3 right-5 z-20 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold shadow-xl backdrop-blur-md transition-colors cursor-pointer ${
                    hasUnseenLatest
                      ? "border-[#b4f416]/70 bg-[#b4f416] text-slate-950 hover:bg-[#c8ff3d]"
                      : "border-sky-400/50 bg-[#0f192d]/95 text-sky-100 hover:bg-[#162440]"
                  }`}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                  <span>{hasUnseenLatest ? "New Answer · Jump to Top" : "Latest Answer"}</span>
                </button>
              )}

              <div
                ref={feedRef}
                onScroll={handleFeedScroll}
                style={{ overflowAnchor: "none" }}
                className="hud-scroll flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 pb-8 space-y-3"
              >
                {/* Memoized Q&A Cards in Newest-First (Reverse Chronological) Order */}
                {qaList.map((item) => (
                  <QACardItem
                    key={item.id}
                    item={item}
                    fontSizePx={fontSizePx}
                    questionFontPx={questionFontPx}
                    isCopied={copiedId === item.id}
                    isSpeaking={speakingId === item.id}
                    onCopy={handleCopyCard}
                    onSpeak={handleSpeakCard}
                  />
                ))}
              </div>
            </div>

            {/* Bottom Docked Input + Telemetry Strip + 2-Row HUD Controls */}
            <div className="relative shrink-0 border-t border-slate-600/35 bg-[#101c30]/75 px-4 pt-3 pb-3.5 space-y-2.5">
              {/* Custom Font Size Popover */}
              {showFontPopover && (
                <div className="absolute bottom-24 right-4 z-30 w-64 rounded-xl border border-slate-600/70 bg-[#0d1424]/98 p-3.5 shadow-2xl space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-100">
                      Q&amp;A Font Size
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-sky-300">
                        {fontSizePx}px
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowFontPopover(false)}
                        className="text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setFontSizePx((v) => Math.max(12, v - 1))
                      }
                      className="rounded-md bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <input
                      type="range"
                      min={12}
                      max={28}
                      step={1}
                      value={fontSizePx}
                      onChange={(e) => setFontSizePx(Number(e.target.value))}
                      className="flex-1 accent-sky-400 cursor-pointer"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setFontSizePx((v) => Math.min(28, v + 1))
                      }
                      className="rounded-md bg-slate-800 p-1.5 text-slate-200 hover:bg-slate-700 cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Tip: Press Alt+F anytime to step font size up quickly.
                  </p>
                </div>
              )}

              {/* Persistent Active DSA Problem Context Pill (No Re-Capture Needed for Follow-Ups) */}
              {profile.dsaModeEnabled && activeProblemContext && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#b4f416]/40 bg-[#141c0b] px-3 py-1.5 text-[11px]">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="inline-flex items-center gap-1 rounded bg-[#b4f416] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#0a0a0a]">
                      <Code2 className="h-3 w-3" />
                      ACTIVE PROBLEM
                    </span>
                    <span className="truncate font-semibold text-white">
                      {activeProblemContext.title}
                    </span>
                    <span className="font-mono text-[10px] text-[#b4f416]">
                      {activeProblemContext.topicPattern} ·{" "}
                      {normalizeProgrammingLanguage(profile.preferredLanguage)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveProblemContext(null);
                      activeProblemContextRef.current = null;
                      void clearActiveProblemContextClient();
                    }}
                    className="inline-flex items-center gap-1 rounded border border-white/10 bg-black/40 px-2 py-0.5 text-[10px] font-medium text-zinc-300 hover:border-rose-400/40 hover:text-rose-200 cursor-pointer shrink-0"
                  >
                    <X className="h-3 w-3" />
                    <span>Clear</span>
                  </button>
                </div>
              )}

              {/* Input Row */}
              <form
                onSubmit={handleSendSubmit}
                className="flex items-center gap-2.5"
              >
                <input
                  type="text"
                  value={questionInput}
                  onChange={(e) => setQuestionInput(e.target.value)}
                  placeholder={
                    profile.dsaModeEnabled && activeProblemContext
                      ? `Ask follow-up on "${activeProblemContext.title}" (e.g., optimize to O(1) space)...`
                      : "Type question here..."
                  }
                  className="flex-1 rounded-lg border border-slate-500/40 bg-[#1a2940]/85 px-3.5 py-2.5 text-sm text-white placeholder-slate-400 focus:border-sky-400/70 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!questionInput.trim()}
                  title={SOFTWARE_SHORTCUT_MAP["send-question"].tooltip}
                  className="shrink-0 rounded-lg bg-[#c6f527] px-5 py-2.5 text-sm font-bold text-[#050709] hover:bg-[#b5e41c] transition-colors disabled:opacity-45 cursor-pointer"
                >
                  Send
                </button>
              </form>

              {(quotaBlockedReason || freeTrialRefillCountdownSec > 0) && (
                freeTrialRefillCountdownSec > 0 ? (
                  <div
                    data-testid="free-trial-cooldown-card"
                    className="rounded-lg border border-[#b4f416]/45 bg-[#12180c] px-3.5 py-2.5 text-xs text-zinc-100 flex flex-wrap items-center justify-between gap-2.5"
                  >
                    <span className="leading-relaxed">
                      <strong className="text-[#b4f416]">
                        Free 5-Min Demo Complete
                      </strong>{" "}
                      — Next 5 free minutes unlock automatically in{" "}
                      <span className="font-mono font-bold text-[#b4f416] tabular-nums">
                        {String(Math.floor(freeTrialRefillCountdownSec / 60)).padStart(2, "0")}
                        :
                        {String(freeTrialRefillCountdownSec % 60).padStart(2, "0")}
                      </span>{" "}
                      (or Upgrade in Billing &amp; Credits for continuous hours).
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={onGoDashboard}
                        className="rounded bg-[#b4f416] px-2.5 py-1 text-[11px] font-bold text-[#0a0a0a] hover:bg-[#c6f527] cursor-pointer"
                      >
                        Upgrade Plan
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReconnect()}
                        className="rounded border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-white/[0.12] cursor-pointer"
                      >
                        Sync Quota (Alt+R)
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-rose-500/45 bg-rose-950/75 px-3.5 py-2 text-xs text-rose-200 flex items-center justify-between gap-2">
                    <span>{quotaBlockedReason}</span>
                    <button
                      type="button"
                      onClick={() => void handleReconnect()}
                      className="shrink-0 rounded bg-rose-500/25 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-500/40 cursor-pointer"
                    >
                      Sync Quota (Alt+R)
                    </button>
                  </div>
                )
              )}

              {(audioSilenceWarning || micDiagError) && isEngineRunning && (
                <div className="rounded-lg border border-amber-400/45 bg-amber-950/60 px-3 py-1.5 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {micDiagError ? `${micDiagError}: ` : ""}
                    {audioSilenceWarning ||
                      "Microphone or audio stream could not capture input. Switch audio mode or grant Mic access."}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedAudioInput("mic-only");
                      selectedAudioInputRef.current = "mic-only";
                      setMicDiagError(null);
                      setAudioSilenceWarning(null);
                      void startSelectedAudioSource("mic-only");
                    }}
                    className="shrink-0 rounded bg-[#a3e635] px-2.5 py-0.5 text-[11px] font-bold text-[#09090b] hover:bg-[#bef264] cursor-pointer"
                  >
                    Switch to Mic Only
                  </button>
                </div>
              )}

              {/* Compact Status Line */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300">
                <div className="flex flex-wrap items-center gap-2.5">
                  <SessionTimerDisplay
                    initialSeconds={timerBaseSeconds}
                    syncVersion={timerSyncVersion}
                    isRunning={
                      isSessionLive &&
                      isConnected &&
                      isSessionRunning &&
                      !isHidden &&
                      glitchCountdown === 0
                    }
                    isEngineRunning={isEngineRunning}
                    unsyncedSecondsRef={unsyncedSecondsRef}
                    onTimeExhausted={handleTimeExhausted}
                  />
                  <span className="text-slate-500">·</span>
                  <span className="tabular-nums">
                    Captures:{" "}
                    <strong className="font-semibold text-white">
                      {capturesUsed}/{captureLimit}
                    </strong>
                  </span>
                  <span className="text-slate-500">·</span>
                  <span className="tabular-nums">
                    {activeSessionToken?.quota?.isAgentDemo ? "Questions: " : "Prompts: "}
                    <strong className="font-semibold text-white">
                      {promptsUsed}/{maxPrompts}
                    </strong>
                  </span>
                  {activeSessionToken?.quota?.isAgentDemo &&
                    demoRefillCountdownSec > 0 && (
                      <span className="inline-flex items-center gap-1 rounded border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300 tabular-nums">
                        Refilling 16 questions in {demoRefillCountdownSec}s...
                      </span>
                    )}
                </div>
              </div>

              {/* Row 1 Control Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Single Master Start / Stop Toggle Button (exact same position) */}
                <button
                  type="button"
                  onClick={() => void handleToggleEngineStartStop()}
                  title={
                    isEngineRunning
                      ? "Stop audio listening, live stream, and AI processing"
                      : "Start audio listening, live stream, shortcuts, and AI processing"
                  }
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-1.5 text-xs font-bold transition-colors cursor-pointer min-w-[88px] justify-center ${
                    isEngineRunning
                      ? "bg-rose-600 text-white hover:bg-rose-500 shadow-sm shadow-rose-950/60"
                      : "bg-[#c6f527] text-[#050709] hover:bg-[#b5e41c] shadow-sm shadow-[#c6f527]/25"
                  }`}
                >
                  {isEngineRunning ? (
                    <>
                      <span className="h-2 w-2 rounded-full bg-white animate-pulse" />
                      <Square className="h-3 w-3 fill-current" />
                      <span>Stop</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>Start</span>
                    </>
                  )}
                </button>

                {/* Audio Mode Cycle Toggle: System + Mic -> Mic Only -> System Only + Live Audio Level Meter */}
                <button
                  type="button"
                  onClick={() => {
                    const nextSource =
                      selectedAudioInput === "call-both"
                        ? "mic-only"
                        : selectedAudioInput === "mic-only"
                          ? "system-loopback"
                          : "call-both";
                    setSelectedAudioInput(nextSource);
                    selectedAudioInputRef.current = nextSource;
                    setMicDiagError(null);
                    setAudioSilenceWarning(null);
                    dgAudioFramesSentRef.current = 0;
                    if (isEngineRunningRef.current && isConnectedRef.current) {
                      void startSelectedAudioSource(nextSource);
                    }
                  }}
                  title={
                    selectedAudioInput === "call-both"
                      ? "Capturing System + Microphone audio. Click to switch to Mic Only."
                      : selectedAudioInput === "mic-only"
                        ? "Capturing Microphone audio only. Click to switch to System Only."
                        : "Capturing System/Tab audio only. Click to switch to System + Mic."
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    selectedAudioInput === "system-loopback"
                      ? "border-sky-400/50 bg-sky-950/40 text-sky-200 hover:bg-sky-900/40"
                      : "border-[#a3e635]/60 bg-[#15200a] text-[#a3e635] hover:bg-[#1d2c0e]"
                  }`}
                >
                  {selectedAudioInput === "system-loopback" ? (
                    <Volume2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <Mic className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span>
                    {selectedAudioInput === "call-both"
                      ? "Audio: System + Mic"
                      : selectedAudioInput === "mic-only"
                        ? "Audio: Mic Only"
                        : "Audio: System Only"}
                  </span>
                  <span
                    aria-hidden="true"
                    className="ml-0.5 inline-flex items-end gap-[2px] h-3.5 w-4 justify-center"
                  >
                    {[0.25, 0.5, 0.75, 1].map((threshold, idx) => {
                      const activeBar =
                        isListening && audioLevelPct >= threshold * 15;
                      const heightPx = activeBar
                        ? Math.max(4, Math.min(14, Math.round((audioLevelPct / 100) * (8 + idx * 2))))
                        : 3;
                      return (
                        <span
                          key={idx}
                          style={{ height: `${heightPx}px` }}
                          className={`w-[2px] rounded-full transition-all duration-100 ${
                            activeBar ? "bg-[#a3e635]" : "bg-current opacity-35"
                          }`}
                        />
                      );
                    })}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleToggleAutoScroll()}
                  title={SOFTWARE_SHORTCUT_MAP["auto-scroll"].tooltip}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    autoScroll
                      ? "border-slate-500/40 bg-[#1c2640]/95 text-sky-300"
                      : "border-slate-700/80 bg-[#141c30]/85 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <ScrollText className="h-3.5 w-3.5" />
                  <span>Scroll: {autoScroll ? "ON" : "OFF"}</span>
                </button>

                <button
                  type="button"
                  onClick={handleInstantAnswerNow}
                  disabled={!isEngineRunning}
                  title={SOFTWARE_SHORTCUT_MAP["answer-now"].tooltip}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                    hasBufferedSpeech
                      ? "bg-[#b4f416] text-[#0a0a0a] shadow-[0_0_16px_rgba(180,244,22,0.5)] ring-1 ring-[#b4f416]"
                      : "border border-[#b4f416]/35 bg-[#1a2210] text-[#d6fa72] hover:bg-[#232f14]"
                  }`}
                >
                  {hasBufferedSpeech && (
                    <span className="h-2 w-2 rounded-full bg-[#0a0a0a] animate-pulse" />
                  )}
                  <Zap className="h-3.5 w-3.5" />
                  <span>
                    Answer Now ({SOFTWARE_SHORTCUT_MAP["answer-now"].comboLabel})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleFastTrigger()}
                  title={SOFTWARE_SHORTCUT_MAP["fast-answer"].tooltip}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2fa877] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#279367] transition-colors cursor-pointer"
                >
                  <Zap className="h-3.5 w-3.5" />
                  <span>Fast ({SOFTWARE_SHORTCUT_MAP["fast-answer"].comboLabel})</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCaptureScreen("alt_s")}
                  title={SOFTWARE_SHORTCUT_MAP["screen-capture"].tooltip}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#c6f527] px-3 py-1.5 text-xs font-bold text-[#050709] hover:bg-[#b5e41c] transition-colors cursor-pointer"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>
                    {hasSharedScreen
                      ? `Capture (${SOFTWARE_SHORTCUT_MAP["screen-capture"].comboLabel})`
                      : `Capture (${SOFTWARE_SHORTCUT_MAP["screen-capture"].comboLabel})`}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCaptureScreen("mobile_companion")}
                  title="Mobile Companion Screen Tap — capture & parse visible problem"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/50 bg-[#1f293f]/95 px-2.5 py-1.5 text-xs font-medium text-slate-100 hover:border-[#b4f416]/50 hover:text-[#b4f416] transition-colors cursor-pointer"
                >
                  <Smartphone className="h-3.5 w-3.5 text-[#b4f416]" />
                  <span>Screen</span>
                </button>

                {/* Video 4s / 6s / 8s / 10s Page Scan */}
                <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-600/50 bg-[#1f293f]/95">
                  <button
                    type="button"
                    onClick={() => void handleVideoPageScan()}
                    disabled={videoScanCountdown > 0}
                    title={SOFTWARE_SHORTCUT_MAP["video-scan"].tooltip}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      videoScanCountdown > 0
                        ? "bg-sky-600 text-white"
                        : "text-slate-100 hover:bg-slate-700/70"
                    }`}
                  >
                    <Video className="h-3.5 w-3.5 text-sky-300" />
                    <span>
                      {videoScanCountdown > 0
                        ? `Scanning ${videoScanCountdown}s`
                        : "Video"}
                    </span>
                  </button>
                  <select
                    aria-label="Video scan duration"
                    value={videoDurationSec}
                    onChange={(e) => setVideoDurationSec(Number(e.target.value))}
                    className="border-l border-slate-600/60 bg-[#162036] px-2 py-1.5 text-xs font-medium text-slate-200 focus:outline-none cursor-pointer"
                  >
                    <option value={4}>4s</option>
                    <option value={6}>6s</option>
                    <option value={8}>8s</option>
                    <option value={10}>10s</option>
                  </select>
                </div>

                {/* Reconnect (Alt+R) */}
                <button
                  type="button"
                  onClick={() => void handleReconnect()}
                  title={SOFTWARE_SHORTCUT_MAP.reconnect.tooltip}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/50 bg-[#1f293f]/95 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700/70 transition-colors cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 text-sky-300 ${
                      isReconnecting ? "animate-spin" : ""
                    }`}
                  />
                  <span>Reconnect</span>
                </button>
              </div>

              {/* Row 2 Control Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                {/* Glitch (4s / 6s / 8s / 10s timed offline pause) */}
                <div className="inline-flex items-center overflow-hidden rounded-lg border border-slate-600/50 bg-[#1f293f]/95">
                  <button
                    type="button"
                    onClick={handleGlitchTrigger}
                    title="Pause internet/stream for selected seconds, then auto-restore"
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      glitchCountdown > 0
                        ? "bg-amber-600 text-white"
                        : "text-slate-200 hover:bg-slate-700/70"
                    }`}
                  >
                    <WifiOff className="h-3.5 w-3.5 text-amber-300" />
                    <span>
                      {glitchCountdown > 0
                        ? `Offline ${glitchCountdown}s`
                        : "Glitch"}
                    </span>
                  </button>
                  <select
                    aria-label="Glitch offline duration"
                    value={glitchDurationSec}
                    onChange={(e) =>
                      setGlitchDurationSec(Number(e.target.value))
                    }
                    className="border-l border-slate-600/60 bg-[#162036] px-2 py-1.5 text-xs font-medium text-slate-200 focus:outline-none cursor-pointer"
                  >
                    <option value={4}>4s</option>
                    <option value={6}>6s</option>
                    <option value={8}>8s</option>
                    <option value={10}>10s</option>
                  </select>
                </div>

                {/* Hide (pauses timer & hides overlay) */}
                <button
                  type="button"
                  onClick={() => {
                    pauseEngineSession(
                      "Overlay hidden — timer paused. Click Start to resume."
                    );
                    if (window.crackpilotDesktop?.isElectron) {
                      void window.crackpilotDesktop.hideWindow();
                    } else {
                      setIsHidden(true);
                    }
                  }}
                  title="Hide Software & pause timer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600/50 bg-[#1f293f]/95 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700/70 transition-colors cursor-pointer"
                >
                  <EyeOff className="h-3.5 w-3.5 text-slate-300" />
                  <span>Hide</span>
                </button>

                {/* Behind / Write (Alt+M) Click-Through Mode Toggle with Smart Hover Restore */}
                <button
                  type="button"
                  onClick={handleToggleBehindMode}
                  onMouseEnter={() => {
                    if (isBehindMode && window.crackpilotDesktop?.setBehindHoverInteractive) {
                      void window.crackpilotDesktop
                        .setBehindHoverInteractive(true)
                        .catch(() => {});
                    }
                  }}
                  onMouseLeave={() => {
                    if (isBehindMode && window.crackpilotDesktop?.setBehindHoverInteractive) {
                      void window.crackpilotDesktop
                        .setBehindHoverInteractive(false)
                        .catch(() => {});
                    }
                  }}
                  aria-pressed={isBehindMode}
                  title={
                    isBehindMode
                      ? `Click-through active: clicks & typing pass to the window behind Crackpilot. Click this button or press ${SOFTWARE_SHORTCUT_MAP["behind-mode"].comboLabel} to turn OFF.`
                      : SOFTWARE_SHORTCUT_MAP["behind-mode"].tooltip
                  }
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-all cursor-pointer ${
                    isBehindMode
                      ? "border-[#b4f416] bg-[#b4f416]/15 text-[#d9ff66] shadow-[0_0_12px_rgba(180,244,22,0.22)]"
                      : "border-slate-600/50 bg-[#1a2234] text-slate-200 hover:bg-slate-700/70"
                  }`}
                >
                  {isBehindMode ? (
                    <span className="h-2 w-2 rounded-full bg-[#b4f416] animate-pulse" />
                  ) : (
                    <MousePointerClick className="h-3.5 w-3.5 text-sky-300" />
                  )}
                  <span>
                    {isBehindMode
                      ? `Behind: ON (${SOFTWARE_SHORTCUT_MAP["behind-mode"].comboLabel})`
                      : `Behind / Write (${SOFTWARE_SHORTCUT_MAP["behind-mode"].comboLabel})`}
                  </span>
                </button>

                {/* Font (Alt+F + Custom Popover Slider) */}
                <button
                  type="button"
                  onClick={() => setShowFontPopover((v) => !v)}
                  title={SOFTWARE_SHORTCUT_MAP["font-size"].tooltip}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                    showFontPopover
                      ? "border-sky-400/70 bg-sky-600/30 text-white"
                      : "border-slate-600/50 bg-[#1f293f]/95 text-slate-200 hover:bg-slate-700/70"
                  }`}
                >
                  <TypeIcon className="h-3.5 w-3.5 text-sky-300" />
                  <span>Font ({fontSizePx}px)</span>
                </button>

                {/* Disconnect (Alt+D) */}
                <button
                  type="button"
                  onClick={handleDisconnect}
                  title={SOFTWARE_SHORTCUT_MAP.disconnect.tooltip}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#9e5370] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#8c4460] transition-colors cursor-pointer"
                >
                  <Power className="h-3.5 w-3.5" />
                  <span>Disconnect</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
