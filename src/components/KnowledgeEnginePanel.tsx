import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardPaste,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";
import {
  MAX_KNOWLEDGE_QUESTIONS,
  loadKnowledgeEntries,
  saveAllKnowledgeEntries,
  subscribeLocalSync,
} from "../lib/clientStore";
import type { KnowledgeEntry } from "../types";

interface EditableQABlock {
  localKey: string;
  id?: string;
  question: string;
  answer: string;
}

interface ParsedBulkPair {
  question: string;
  answer: string;
}

function makeLocalKey(): string {
  return `row-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function createBlankBlock(): EditableQABlock {
  return {
    localKey: makeLocalKey(),
    question: "",
    answer: "",
  };
}

function entriesToBlocks(entries: KnowledgeEntry[]): EditableQABlock[] {
  if (!Array.isArray(entries) || entries.length === 0) {
    return [createBlankBlock()];
  }
  return entries.slice(0, MAX_KNOWLEDGE_QUESTIONS).map((e) => ({
    localKey: e.id || makeLocalKey(),
    id: e.id,
    question: e.question,
    answer: e.answer,
  }));
}

function parseBulkQAInput(raw: string): ParsedBulkPair[] {
  const text = (raw || "").replace(/\r\n/g, "\n").trim();
  if (!text) return [];

  const results: ParsedBulkPair[] = [];
  const lines = text.split("\n");
  let currentQ = "";
  let currentA = "";
  let mode: "none" | "q" | "a" = "none";

  const flush = () => {
    const q = currentQ.trim();
    const a = currentA.trim();
    if (q && a) {
      results.push({ question: q, answer: a });
    }
    currentQ = "";
    currentA = "";
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    const qMatch = line.match(/^(?:q\d*|question\s*\d*)\s*[:.-]\s*(.+)$/i);
    const aMatch = line.match(/^(?:a\d*|answer\s*\d*)\s*[:.-]\s*(.+)$/i);

    if (qMatch) {
      if (currentQ && currentA) flush();
      currentQ = qMatch[1].trim();
      currentA = "";
      mode = "q";
      continue;
    }

    if (aMatch) {
      currentA = aMatch[1].trim();
      mode = "a";
      continue;
    }

    if (!line) {
      if (mode === "a" && currentA) currentA += "\n";
      continue;
    }

    if (mode === "q") {
      currentQ = currentQ ? `${currentQ} ${line}` : line;
    } else if (mode === "a") {
      currentA = currentA ? `${currentA}\n${line}` : line;
    }
  }

  flush();
  return results;
}

interface KnowledgeEnginePanelProps {
  tokenKey?: string;
}

export function KnowledgeEnginePanel({ tokenKey }: KnowledgeEnginePanelProps) {
  const [blocks, setBlocks] = useState<EditableQABlock[]>([createBlankBlock()]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  // Bulk Paste helper (optional quick import into the unified form, respects 300 cap)
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkRawText, setBulkRawText] = useState("");

  // Feedback toast & limit error notice
  const [notice, setNotice] = useState<{
    type: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!notice || notice.type !== "success") return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void loadKnowledgeEntries(tokenKey)
      .then((list) => {
        if (active) {
          setBlocks(entriesToBlocks(list));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const unsub = subscribeLocalSync((msg) => {
      if (
        msg.type === "knowledge_updated" &&
        Array.isArray(msg.knowledgeEntries)
      ) {
        setBlocks(entriesToBlocks(msg.knowledgeEntries));
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [tokenKey]);

  const parsedBulkPairs = useMemo(
    () => parseBulkQAInput(bulkRawText),
    [bulkRawText]
  );

  const isAtLimit = blocks.length >= MAX_KNOWLEDGE_QUESTIONS;

  const handleUpdateBlock = (
    localKey: string,
    field: "question" | "answer",
    value: string
  ) => {
    setBlocks((prev) =>
      prev.map((row) =>
        row.localKey === localKey ? { ...row, [field]: value } : row
      )
    );
  };

  const handleAddMoreQuestion = () => {
    if (blocks.length >= MAX_KNOWLEDGE_QUESTIONS) {
      setNotice({
        type: "warning",
        text: `Maximum limit of ${MAX_KNOWLEDGE_QUESTIONS} custom questions reached.`,
      });
      return;
    }
    setBlocks((prev) => [...prev, createBlankBlock()]);
  };

  const handleDeleteBlock = (localKey: string) => {
    setBlocks((prev) => {
      if (prev.length <= 1) {
        return [createBlankBlock()];
      }
      return prev.filter((row) => row.localKey !== localKey);
    });
  };

  const handleApplyBulkPaste = () => {
    if (parsedBulkPairs.length === 0) return;

    setBlocks((prev) => {
      // Remove trailing blank initial row if it has nothing typed yet
      const nonEmptyExisting = prev.filter(
        (b) => b.question.trim().length > 0 || b.answer.trim().length > 0
      );
      const remaining = MAX_KNOWLEDGE_QUESTIONS - nonEmptyExisting.length;
      if (remaining <= 0) {
        setNotice({
          type: "warning",
          text: `Maximum limit of ${MAX_KNOWLEDGE_QUESTIONS} custom questions reached.`,
        });
        return prev;
      }

      const toAppend = parsedBulkPairs.slice(0, remaining).map((pair) => ({
        localKey: makeLocalKey(),
        question: pair.question,
        answer: pair.answer,
      }));
      const combined = [...nonEmptyExisting, ...toAppend];
      if (parsedBulkPairs.length > remaining) {
        setNotice({
          type: "warning",
          text: `Added ${toAppend.length} pairs. Maximum limit of ${MAX_KNOWLEDGE_QUESTIONS} custom questions reached.`,
        });
      } else {
        setNotice({
          type: "success",
          text: `Added ${toAppend.length} Q&A pair${toAppend.length === 1 ? "" : "s"} to your list — click Save to persist.`,
        });
      }
      return combined.length > 0 ? combined : [createBlankBlock()];
    });

    setBulkRawText("");
    setShowBulkModal(false);
  };

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);

    const validBlocks = blocks.filter(
      (b) => b.question.trim().length > 0 && b.answer.trim().length > 0
    );

    const incompleteCount = blocks.filter(
      (b) =>
        (b.question.trim().length > 0 && b.answer.trim().length === 0) ||
        (b.question.trim().length === 0 && b.answer.trim().length > 0)
    ).length;

    if (incompleteCount > 0) {
      setNotice({
        type: "error",
        text: `Please fill in both the Interviewer Question and Your Prepared Answer (or delete ${incompleteCount === 1 ? "the incomplete block" : `${incompleteCount} incomplete blocks`}) before saving.`,
      });
      return;
    }

    if (validBlocks.length > MAX_KNOWLEDGE_QUESTIONS) {
      setNotice({
        type: "warning",
        text: `Maximum limit of ${MAX_KNOWLEDGE_QUESTIONS} custom questions reached.`,
      });
      return;
    }

    setSaving(true);
    try {
      const result = await saveAllKnowledgeEntries(
        validBlocks.map((b) => ({
          id: b.id,
          question: b.question,
          answer: b.answer,
        })),
        tokenKey
      );
      setBlocks(entriesToBlocks(result.entries));
      setNotice({
        type: "success",
        text:
          result.savedCount > 0
            ? `Saved successfully (${result.savedCount} custom Q&A${result.savedCount === 1 ? "" : "s"} synced live).`
            : "Saved successfully.",
      });
    } catch (err) {
      setNotice({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Could not save Knowledge Engine entries.",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Top-Right {count} / 300 Questions Counter Badge */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-5 w-5 text-[#b4f416]" />
            <h1 className="text-2xl font-bold text-white">Knowledge Engine</h1>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
            Store your custom technical interview questions &amp; prepared
            answers. Direct matches surface your exact saved technical answer
            immediately during live interviews.
          </p>
        </div>

        <span className="inline-flex items-center gap-2 rounded-full border border-[#b4f416]/40 bg-[#1a2210] px-3.5 py-1.5 font-mono text-[11px] font-bold text-[#b4f416] tabular-nums">
          <span className="h-2 w-2 rounded-full bg-[#b4f416]" />
          <span>
            {blocks.length} / {MAX_KNOWLEDGE_QUESTIONS} Questions
          </span>
        </span>
      </div>

      {/* Two-Column Informational Guidance Box ("What You Can Add" vs. "What You Cannot Add") */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-5 space-y-4">
        <p className="text-xs leading-relaxed text-zinc-200">
          Add custom technical interview questions &amp; answers only. Personal
          information is not allowed here. Crackpilot gives these saved
          technical answers top priority during your live interview.
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          {/* Column 1: What You Can Add (Green/Lime Accent) */}
          <div className="rounded-xl border border-[#b4f416]/25 bg-[#b4f416]/[0.04] p-4 space-y-2.5">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-[#b4f416] shrink-0" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#b4f416]">
                What You Can Add
              </h2>
            </div>
            <ul className="space-y-1.5 text-xs leading-relaxed text-zinc-300">
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#b4f416] shrink-0" />
                <span>
                  Core technical concepts, frameworks &amp; language-specific
                  Q&amp;As
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#b4f416] shrink-0" />
                <span>
                  System design, API, database &amp; architecture technical
                  questions
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#b4f416] shrink-0" />
                <span>
                  Debugging, optimization &amp; role-specific technical
                  interview questions
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-[#b4f416] shrink-0" />
                <span>
                  Up to{" "}
                  <strong className="text-white">
                    300 custom technical question-and-answer pairs
                  </strong>
                </span>
              </li>
            </ul>
          </div>

          {/* Column 2: What You Cannot Add (Amber/Red Accent) */}
          <div className="rounded-xl border border-rose-500/30 bg-amber-500/[0.05] p-4 space-y-2.5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0" />
              <h2 className="text-xs font-bold uppercase tracking-wider text-amber-300">
                What You Cannot Add
              </h2>
            </div>
            <ul className="space-y-1.5 text-xs leading-relaxed text-zinc-300">
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-rose-400 shrink-0" />
                <span>
                  <strong className="text-white">
                    Personal information, self-introduction, bio, or personal
                    background stories
                  </strong>
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-amber-300 shrink-0" />
                <span>
                  Unrelated non-interview prompts or off-topic chat queries
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-amber-300 shrink-0" />
                <span>
                  Sensitive credentials, passwords, or restricted/abusive
                  content
                </span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 rounded-full bg-amber-300 shrink-0" />
                <span>
                  More than the maximum limit of{" "}
                  <strong className="text-amber-200">
                    300 technical questions
                  </strong>
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs font-medium ${
            notice.type === "success"
              ? "border-[#b4f416]/40 bg-[#1a2210] text-[#e3fa93]"
              : notice.type === "warning"
                ? "border-amber-400/40 bg-amber-500/10 text-amber-200"
                : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {notice.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-[#b4f416] shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            )}
            <span>{notice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss message"
            className="rounded p-0.5 hover:bg-white/10 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Unified Knowledge Engine Container */}
      <form
        onSubmit={handleSaveAll}
        className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white">
              Custom Interview Questions &amp; Answers
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              Exact questions return your prepared answer immediately; slightly
              different or twisted follow-ups automatically use Crackpilot AI.
            </p>
          </div>
          <button
            type="button"
            disabled={isAtLimit && !showBulkModal}
            onClick={() => setShowBulkModal((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
              showBulkModal
                ? "border-[#b4f416]/50 bg-[#1a2210] text-[#b4f416]"
                : "border-white/12 bg-[#0a0a0a] text-zinc-200 hover:border-[#b4f416]/40 hover:text-white"
            }`}
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-[#b4f416]" />
            <span>Bulk Paste (Q&amp;A)</span>
          </button>
        </div>

        {/* Optional Bulk Paste Drawer (No Category Dropdown) */}
        {showBulkModal && (
          <div className="rounded-xl border border-[#b4f416]/30 bg-[#0a0a0a] p-4 space-y-3">
            <div className="space-y-0.5">
              <p className="text-xs font-bold text-white">
                Bulk Paste Prepared Q&amp;A Notes
              </p>
              <p className="text-[11px] text-zinc-400">
                Paste pairs using <code className="text-[#b4f416]">Q:</code> and{" "}
                <code className="text-[#b4f416]">A:</code> lines to add them
                directly into your list below (up to {MAX_KNOWLEDGE_QUESTIONS}{" "}
                total).
              </p>
            </div>

            <textarea
              rows={5}
              value={bulkRawText}
              onChange={(e) => setBulkRawText(e.target.value)}
              placeholder={`Q: What is the difference between Virtual DOM and Real DOM?\nA: The real DOM is the actual tree of HTML elements the browser renders. The virtual DOM is a lightweight copy React keeps in memory so it can diff changes and update only what actually changed.\n\nQ: How does database indexing speed up SQL queries?\nA: An index works like a book's table of contents using a B-tree structure, letting the database jump directly to matching rows instead of scanning the entire table.`}
              className="w-full rounded-lg border border-white/10 bg-[#111111] p-3 font-mono text-xs leading-relaxed text-zinc-200 placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="font-mono text-[11px] text-zinc-400">
                Detected pairs:{" "}
                <strong
                  className={
                    parsedBulkPairs.length > 0
                      ? "text-[#b4f416]"
                      : "text-zinc-500"
                  }
                >
                  {parsedBulkPairs.length}
                </strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowBulkModal(false)}
                  className="rounded-lg border border-white/10 px-3 py-1.5 text-xs font-medium text-zinc-400 hover:text-white cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={parsedBulkPairs.length === 0 || isAtLimit}
                  onClick={handleApplyBulkPaste}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#b4f416] px-4 py-1.5 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    Add {parsedBulkPairs.length} Pair
                    {parsedBulkPairs.length === 1 ? "" : "s"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Repeatable Numbered Q&A Blocks */}
        {loading ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-8 text-center text-xs text-zinc-500">
            Loading your custom interview Q&amp;As...
          </div>
        ) : (
          <div className="space-y-4">
            {blocks.map((block, idx) => (
              <div
                key={block.localKey}
                className="rounded-xl border border-white/[0.08] bg-[#0a0a0a] p-4 sm:p-5 space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 font-mono text-xs font-bold text-[#b4f416]">
                    Question #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeleteBlock(block.localKey)}
                    title={`Delete Question #${idx + 1}`}
                    aria-label={`Delete Question #${idx + 1}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#111111] px-2 py-1 text-[11px] text-zinc-400 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 transition-colors cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor={`ke-q-${block.localKey}`}
                    className="block text-xs font-semibold text-zinc-300"
                  >
                    Interviewer Question
                  </label>
                  <input
                    id={`ke-q-${block.localKey}`}
                    type="text"
                    value={block.question}
                    onChange={(e) =>
                      handleUpdateBlock(
                        block.localKey,
                        "question",
                        e.target.value
                      )
                    }
                    placeholder="e.g. How did you optimize performance in your large React application?"
                    className="w-full rounded-xl border border-white/10 bg-[#111111] px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor={`ke-a-${block.localKey}`}
                    className="block text-xs font-semibold text-zinc-300"
                  >
                    Your Prepared Answer
                  </label>
                  <textarea
                    id={`ke-a-${block.localKey}`}
                    rows={4}
                    value={block.answer}
                    onChange={(e) =>
                      handleUpdateBlock(
                        block.localKey,
                        "answer",
                        e.target.value
                      )
                    }
                    placeholder="Write the exact technical explanation you want Crackpilot to display when this question is asked..."
                    className="w-full rounded-xl border border-white/10 bg-[#111111] p-3.5 text-sm leading-relaxed text-zinc-100 placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Strict 300-Question Cap Notice */}
        {isAtLimit && (
          <div className="flex items-center gap-2 rounded-xl border border-amber-400/35 bg-amber-500/10 px-4 py-2.5 text-xs font-medium text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0" />
            <span>Maximum limit of 300 custom questions reached.</span>
          </div>
        )}

        {/* Bottom Action Bar: Left = "+ Add More Questions" | Right = "Save" */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.07] pt-4">
          <button
            type="button"
            disabled={isAtLimit}
            onClick={handleAddMoreQuestion}
            className="inline-flex items-center gap-2 rounded-full border border-[#b4f416]/45 bg-[#1a2210] px-5 py-2.5 text-xs font-bold text-[#b4f416] hover:bg-[#232f15] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Plus className="h-4 w-4" />
            <span>+ Add More Questions</span>
          </button>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-full bg-[#b4f416] px-6 py-2.5 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? "Saving..." : "Save"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
