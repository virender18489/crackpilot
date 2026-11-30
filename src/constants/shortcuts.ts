export type SoftwareShortcutId =
  | "answer-now"
  | "screen-capture"
  | "fast-answer"
  | "behind-mode"
  | "send-question"
  | "video-scan"
  | "auto-scroll"
  | "font-size"
  | "reconnect"
  | "disconnect";

export interface SoftwareShortcutItem {
  id: SoftwareShortcutId;
  title: string;
  description: string;
  keys: readonly string[];
  altKeys?: readonly string[];
  comboLabel: string;
  tooltip: string;
  isGlobalOs?: boolean;
}

export const SOFTWARE_SHORTCUTS: readonly SoftwareShortcutItem[] = [
  {
    id: "answer-now",
    title: "Answer Now (Instant Flush)",
    description:
      "Immediately combines the buffered speech transcript and active interim text, triggers an instant AI answer without waiting for silence, and clears the buffer.",
    keys: ["Alt", "A"],
    comboLabel: "Alt+A",
    tooltip: "Flush buffered speech & answer immediately (Alt+A)",
    isGlobalOs: true,
  },
  {
    id: "screen-capture",
    title: "Screen Capture",
    description:
      "Captures the current screen and extracts/solves coding, MCQ, or written interview questions immediately.",
    keys: ["Alt", "S"],
    comboLabel: "Alt+S",
    tooltip: "Capture screen / chat box / DSA problem (Alt+S)",
  },
  {
    id: "fast-answer",
    title: "Fast Answer Trigger",
    description:
      "Forces an instant AI answer on the current live transcript without waiting for silence timeout.",
    keys: ["Alt", "X"],
    comboLabel: "Alt+X",
    tooltip: "Force instant answer on current live transcript (Alt+X)",
  },
  {
    id: "behind-mode",
    title: "Behind / Write Mode Toggle",
    description:
      "Switches the overlay between click-through stealth mode (behind/passive) and interactive typing mode.",
    keys: ["Alt", "M"],
    comboLabel: "Alt+M",
    tooltip:
      "Enable Behind / Write Mode (Alt+M): keep overlay visible on top while clicking & typing directly behind it.",
    isGlobalOs: true,
  },
  {
    id: "send-question",
    title: "Send Typed Question",
    description:
      "Submits any question typed manually in the overlay input bar or locks in an active live transcript.",
    keys: ["Enter"],
    comboLabel: "Enter",
    tooltip: "Send typed question immediately (Enter)",
  },
  {
    id: "video-scan",
    title: "Video Page Scan",
    description:
      "Records a timed 4s–10s screen scan across scrolled pages to capture and solve multi-part questions.",
    keys: ["Alt", "V"],
    comboLabel: "Alt+V",
    tooltip:
      "Record timed screen video across page to solve all questions (Alt+V)",
  },
  {
    id: "auto-scroll",
    title: "Auto-Scroll Toggle",
    description:
      "Toggles live Q&A feed auto-scrolling ON or OFF so you can read answers at your own pace.",
    keys: ["Alt", "T"],
    altKeys: ["Ctrl", "T"],
    comboLabel: "Alt+T / Ctrl+T",
    tooltip: "Auto-Scroll ON/OFF (Alt+T / Ctrl+T)",
  },
  {
    id: "font-size",
    title: "Cycle Font Size",
    description:
      "Steps the overlay Q&A text size up quickly for effortless reading during live rounds.",
    keys: ["Alt", "F"],
    comboLabel: "Alt+F",
    tooltip: "Adjust Q&A font size (Alt+F)",
  },
  {
    id: "reconnect",
    title: "Instant Reconnect & Sync",
    description:
      "Reconnects the live event stream and syncs remaining session minutes, captures, and prompt quota.",
    keys: ["Alt", "R"],
    comboLabel: "Alt+R",
    tooltip: "Instant Reconnect & quota sync (Alt+R)",
  },
  {
    id: "disconnect",
    title: "Disconnect Session",
    description:
      "Stops audio listening, saves the current session transcript, and signs out cleanly.",
    keys: ["Alt", "D"],
    comboLabel: "Alt+D",
    tooltip: "Disconnect Session (Alt+D)",
  },
] as const;

export const SOFTWARE_SHORTCUT_MAP: Record<
  SoftwareShortcutId,
  SoftwareShortcutItem
> = SOFTWARE_SHORTCUTS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<SoftwareShortcutId, SoftwareShortcutItem>
);
