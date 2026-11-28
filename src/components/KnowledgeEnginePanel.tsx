import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Edit3,
  PauseCircle,
  PlayCircle,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";
import {
  bulkImportKnowledgeEntries,
  createKnowledgeEntry,
  deleteKnowledgeEntry,
  loadKnowledgeEntries,
  subscribeLocalSync,
  updateKnowledgeEntry,
} from "../lib/clientStore";
import type { KnowledgeCategory, KnowledgeEntry } from "../types";

const KNOWLEDGE_CATEGORIES: KnowledgeCategory[] = [
  "Technical",
  "Project / Architecture",
  "Coding / DSA",
  "Behavioral / HR",
];

const CATEGORY_BADGE_STYLES: Record<KnowledgeCategory, string> = {
  Technical: "border-sky-400/30 bg-sky-500/10 text-sky-300",
  "Project / Architecture": "border-violet-400/30 bg-violet-500/10 text-violet-300",
  "Coding / DSA": "border-[#b4f416]/35 bg-[#b4f416]/10 text-[#d8fb7a]",
  "Behavioral / HR": "border-amber-400/30 bg-amber-500/10 text-amber-300",
};

interface ParsedBulkPair {
  question: string;
  answer: string;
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
  const [entries, setEntries] = useState<KnowledgeEntry[]>([]);
  const [loading, setLoading] = useState(true);

  // Single add form
  const [questionInput, setQuestionInput] = useState("");
  const [answerInput, setAnswerInput] = useState("");
  const [categoryInput, setCategoryInput] =
    useState<KnowledgeCategory>("Technical");
  const [submitting, setSubmitting] = useState(false);

  // Bulk paste modal/panel
  const [showBulkModal, setShowBulkModal] = useState(false);
  const [bulkRawText, setBulkRawText] = useState("");
  const [bulkCategory, setBulkCategory] =
    useState<KnowledgeCategory>("Technical");
  const [bulkImporting, setBulkImporting] = useState(false);

  // Search & filter
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<
    "All" | KnowledgeCategory
  >("All");

  // Inline editing
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editQuestion, setEditQuestion] = useState("");
  const [editAnswer, setEditAnswer] = useState("");
  const [editCategory, setEditCategory] =
    useState<KnowledgeCategory>("Technical");
  const [savingEdit, setSavingEdit] = useState(false);

  // Instant feedback toast
  const [notice, setNotice] = useState<string | null>(null);

  const showNotice = (msg: string) => {
    setNotice(msg);
  };

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void loadKnowledgeEntries(tokenKey)
      .then((list) => {
        if (active) setEntries(list);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const unsub = subscribeLocalSync((msg) => {
      if (msg.type === "knowledge_updated" && Array.isArray(msg.knowledgeEntries)) {
        setEntries(msg.knowledgeEntries);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [tokenKey]);

  const activeCount = useMemo(
    () => entries.filter((e) => e.active !== false).length,
    [entries]
  );

  const parsedBulkPairs = useMemo(
    () => parseBulkQAInput(bulkRawText),
    [bulkRawText]
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((item) => {
      if (categoryFilter !== "All" && item.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        item.question.toLowerCase().includes(q) ||
        item.answer.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [entries, searchQuery, categoryFilter]);

  const handleAddEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = questionInput.trim();
    const a = answerInput.trim();
    if (!q || !a) return;

    setSubmitting(true);
    try {
      const result = await createKnowledgeEntry({
        question: q,
        answer: a,
        category: categoryInput,
        tokenKey,
      });
      setEntries(result.entries);
      setQuestionInput("");
      setAnswerInput("");
      showNotice(
        "Saved to Knowledge Engine & synced live — Crackpilot will surface this exact answer when asked."
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleBulkImport = async () => {
    if (parsedBulkPairs.length === 0) return;
    setBulkImporting(true);
    try {
      const result = await bulkImportKnowledgeEntries(
        parsedBulkPairs.map((pair) => ({
          question: pair.question,
          answer: pair.answer,
          category: bulkCategory,
        })),
        bulkCategory,
        tokenKey
      );
      setEntries(result.entries);
      setBulkRawText("");
      setShowBulkModal(false);
      showNotice(
        `Imported ${result.importedCount} custom Q&A${result.importedCount === 1 ? "" : "s"} into your Knowledge Engine.`
      );
    } finally {
      setBulkImporting(false);
    }
  };

  const startEditing = (entry: KnowledgeEntry) => {
    setEditingId(entry.id);
    setEditQuestion(entry.question);
    setEditAnswer(entry.answer);
    setEditCategory(entry.category);
  };

  const handleSaveEdit = async (id: string) => {
    if (!editQuestion.trim() || !editAnswer.trim()) return;
    setSavingEdit(true);
    try {
      const next = await updateKnowledgeEntry(id, {
        question: editQuestion.trim(),
        answer: editAnswer.trim(),
        category: editCategory,
      });
      setEntries(next);
      setEditingId(null);
      showNotice("Updated custom Q&A and synced live.");
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleActive = async (entry: KnowledgeEntry) => {
    const next = await updateKnowledgeEntry(entry.id, {
      active: !entry.active,
    });
    setEntries(next);
    showNotice(
      !entry.active
        ? "Q&A activated for live interviews."
        : "Q&A paused — Crackpilot will use standard AI until re-enabled."
    );
  };

  const handleDelete = async (id: string) => {
    const next = await deleteKnowledgeEntry(id);
    setEntries(next);
    if (editingId === id) setEditingId(null);
    showNotice("Removed Q&A from Knowledge Engine.");
  };

  return (
    <div className="space-y-6">
      {/* Header + Active Count Badge */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <BookOpen className="h-5 w-5 text-[#b4f416]" />
            <h1 className="text-2xl font-bold text-white">Knowledge Engine</h1>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-zinc-400">
            Store your custom interview questions &amp; prepared answers. When
            asked during a live interview, Crackpilot surfaces your exact saved
            answer immediately.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#b4f416]/40 bg-[#1a2210] px-3.5 py-1.5 font-mono text-[11px] font-bold text-[#b4f416]">
            <span className="h-2 w-2 rounded-full bg-[#b4f416]" />
            <span>
              {activeCount} Custom Q&amp;A{activeCount === 1 ? "" : "s"} Active
            </span>
          </span>
        </div>
      </div>

      {/* Instant Feedback Toast */}
      {notice && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#b4f416]/40 bg-[#1a2210] px-4 py-2.5 text-xs font-medium text-[#e3fa93]">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-[#b4f416] shrink-0" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss notification"
            className="rounded p-0.5 text-[#c6f527] hover:bg-white/10 cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Add Question & Answer Form */}
      <form
        onSubmit={handleAddEntry}
        className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white">
              Add Custom Interview Q&amp;A
            </h2>
            <p className="mt-0.5 text-[11px] text-zinc-400">
              Works for both exact and paraphrased interviewer questions in real
              time.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowBulkModal((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              showBulkModal
                ? "border-[#b4f416]/50 bg-[#1a2210] text-[#b4f416]"
                : "border-white/12 bg-[#0a0a0a] text-zinc-200 hover:border-[#b4f416]/40 hover:text-white"
            }`}
          >
            <ClipboardPaste className="h-3.5 w-3.5 text-[#b4f416]" />
            <span>Bulk Paste (Q&amp;A)</span>
          </button>
        </div>

        {/* Bulk Paste Expandable Drawer */}
        {showBulkModal && (
          <div className="rounded-xl border border-[#b4f416]/30 bg-[#0a0a0a] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <p className="text-xs font-bold text-white">
                  Bulk Import Prepared Q&amp;A Notes
                </p>
                <p className="text-[11px] text-zinc-400">
                  Paste multiple pairs using{" "}
                  <code className="text-[#b4f416]">Q:</code> and{" "}
                  <code className="text-[#b4f416]">A:</code> lines — Crackpilot
                  parses and imports them in 1 click.
                </p>
              </div>
              <select
                value={bulkCategory}
                onChange={(e) =>
                  setBulkCategory(e.target.value as KnowledgeCategory)
                }
                aria-label="Bulk import category"
                className="rounded-lg border border-white/12 bg-[#111111] px-2.5 py-1.5 text-xs text-zinc-200 focus:border-[#b4f416] focus:outline-none"
              >
                {KNOWLEDGE_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <textarea
              rows={6}
              value={bulkRawText}
              onChange={(e) => setBulkRawText(e.target.value)}
              placeholder={`Q: How did you optimize performance in your large React application?\nA: In my last React project, I used React Profiler to catch wasted re-renders, memoized heavy list rows, virtualized our main table, and code-split admin routes to cut load time by 45%.\n\nQ: Tell me about a production outage you fixed.\nA: During a peak sale, our checkout API spiked on DB connections...`}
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
                  disabled={bulkImporting || parsedBulkPairs.length === 0}
                  onClick={() => void handleBulkImport()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#b4f416] px-4 py-1.5 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    {bulkImporting
                      ? "Importing..."
                      : `Import ${parsedBulkPairs.length} Pair${parsedBulkPairs.length === 1 ? "" : "s"}`}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-2">
            <label
              htmlFor="ke-question-input"
              className="block text-xs font-semibold text-zinc-300"
            >
              Interviewer Question
            </label>
            <input
              id="ke-question-input"
              type="text"
              required
              value={questionInput}
              onChange={(e) => setQuestionInput(e.target.value)}
              placeholder="e.g. How did you optimize performance in your large React application?"
              className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] px-3.5 py-2.5 text-sm text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="ke-category-select"
              className="block text-xs font-semibold text-zinc-300"
            >
              Category / Tag
            </label>
            <select
              id="ke-category-select"
              value={categoryInput}
              onChange={(e) =>
                setCategoryInput(e.target.value as KnowledgeCategory)
              }
              className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] px-3.5 py-2.5 text-sm text-white focus:border-[#b4f416] focus:outline-none"
            >
              {KNOWLEDGE_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="ke-answer-input"
            className="block text-xs font-semibold text-zinc-300"
          >
            Your Prepared Answer
          </label>
          <textarea
            id="ke-answer-input"
            rows={4}
            required
            value={answerInput}
            onChange={(e) => setAnswerInput(e.target.value)}
            placeholder="Write the exact answer, project metrics, or spoken story you want Crackpilot to display when this question is asked..."
            className="w-full rounded-xl border border-white/10 bg-[#0a0a0a] p-3.5 text-sm leading-relaxed text-zinc-100 placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-[11px] text-zinc-500">
            Active entries take priority over generic AI generation with sub-10ms
            instant lookup.
          </p>
          <button
            type="submit"
            disabled={
              submitting || !questionInput.trim() || !answerInput.trim()
            }
            className="inline-flex items-center gap-2 rounded-full bg-[#b4f416] px-5 py-2.5 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
          >
            <Plus className="h-4 w-4" />
            <span>
              {submitting ? "Saving..." : "+ Add to Knowledge Engine"}
            </span>
          </button>
        </div>
      </form>

      {/* Saved Knowledge Library */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#111111] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-white">
              Saved Knowledge Library{" "}
              <span className="ml-1.5 font-mono text-xs font-normal text-zinc-500">
                ({entries.length})
              </span>
            </h2>
            <p className="text-[11px] text-zinc-400">
              Search, edit, pause, or remove your custom interview Q&amp;As.
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search questions or answers..."
              className="w-full rounded-lg border border-white/10 bg-[#0a0a0a] py-2 pl-8 pr-3 text-xs text-white placeholder-zinc-500 focus:border-[#b4f416] focus:outline-none"
            />
          </div>
        </div>

        {/* Category Filter Bar */}
        <div className="flex flex-wrap items-center gap-1.5">
          {(["All", ...KNOWLEDGE_CATEGORIES] as const).map((cat) => {
            const selected = categoryFilter === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  selected
                    ? "border-[#b4f416]/50 bg-[#1a2210] text-[#b4f416]"
                    : "border-white/[0.07] bg-[#0a0a0a] text-zinc-400 hover:border-white/15 hover:text-zinc-200"
                }`}
              >
                {cat}
              </button>
            );
          })}
        </div>

        {loading ? (
          <div className="rounded-xl border border-white/[0.06] bg-[#0a0a0a] p-8 text-center text-xs text-zinc-500">
            Loading Knowledge Engine entries...
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 bg-[#0a0a0a] p-8 text-center space-y-1.5">
            <p className="text-sm font-semibold text-zinc-200">
              {entries.length === 0
                ? "No custom Q&As added yet"
                : "No Q&As match your current search or filter"}
            </p>
            <p className="text-xs text-zinc-500">
              {entries.length === 0
                ? "Add your first question and prepared answer above, or use Bulk Paste (Q&A) to import your interview notes."
                : "Try clearing the search bar or switching the category filter."}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {filteredEntries.map((entry) => {
              const isEditing = editingId === entry.id;
              return (
                <div
                  key={entry.id}
                  className={`rounded-xl border p-4 transition-colors ${
                    entry.active
                      ? "border-white/[0.08] bg-[#0a0a0a]"
                      : "border-white/[0.05] bg-[#0a0a0a]/60 opacity-70"
                  }`}
                >
                  {isEditing ? (
                    <div className="space-y-3">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <input
                          type="text"
                          value={editQuestion}
                          onChange={(e) => setEditQuestion(e.target.value)}
                          className="sm:col-span-2 rounded-lg border border-[#b4f416]/45 bg-[#111111] px-3 py-2 text-xs font-medium text-white focus:border-[#b4f416] focus:outline-none"
                        />
                        <select
                          value={editCategory}
                          onChange={(e) =>
                            setEditCategory(e.target.value as KnowledgeCategory)
                          }
                          className="rounded-lg border border-white/12 bg-[#111111] px-3 py-2 text-xs text-white focus:border-[#b4f416] focus:outline-none"
                        >
                          {KNOWLEDGE_CATEGORIES.map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>
                      <textarea
                        rows={4}
                        value={editAnswer}
                        onChange={(e) => setEditAnswer(e.target.value)}
                        className="w-full rounded-lg border border-white/12 bg-[#111111] p-3 text-xs leading-relaxed text-zinc-100 focus:border-[#b4f416] focus:outline-none"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-zinc-400 hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={
                            savingEdit ||
                            !editQuestion.trim() ||
                            !editAnswer.trim()
                          }
                          onClick={() => void handleSaveEdit(entry.id)}
                          className="inline-flex items-center gap-1.5 rounded-full bg-[#b4f416] px-4 py-1.5 text-xs font-bold text-[#0a0a0a] hover:bg-[#c6f527] cursor-pointer disabled:opacity-50"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>{savingEdit ? "Saving..." : "Save Changes"}</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                                CATEGORY_BADGE_STYLES[entry.category]
                              }`}
                            >
                              {entry.category}
                            </span>
                            <span
                              className={`inline-flex items-center gap-1 font-mono text-[10px] font-semibold ${
                                entry.active
                                  ? "text-[#b4f416]"
                                  : "text-zinc-500"
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  entry.active ? "bg-[#b4f416]" : "bg-zinc-600"
                                }`}
                              />
                              {entry.active ? "Active" : "Paused"}
                            </span>
                          </div>
                          <h3 className="text-sm font-bold text-white leading-snug">
                            Q: {entry.question}
                          </h3>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleToggleActive(entry)}
                            title={
                              entry.active
                                ? "Pause this Q&A"
                                : "Activate this Q&A"
                            }
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                              entry.active
                                ? "border-[#b4f416]/35 bg-[#1a2210] text-[#b4f416] hover:bg-[#222d14]"
                                : "border-white/10 bg-[#111111] text-zinc-400 hover:text-zinc-100"
                            }`}
                          >
                            {entry.active ? (
                              <>
                                <PauseCircle className="h-3.5 w-3.5" />
                                <span>Active</span>
                              </>
                            ) : (
                              <>
                                <PlayCircle className="h-3.5 w-3.5" />
                                <span>Paused</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => startEditing(entry)}
                            title="Edit Q&A"
                            className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#111111] px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-white/25 hover:text-white transition-colors cursor-pointer"
                          >
                            <Edit3 className="h-3 w-3" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleDelete(entry.id)}
                            title="Delete Q&A"
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:border-rose-400/50 hover:bg-rose-500/20 hover:text-rose-100 transition-colors cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>

                      <p className="whitespace-pre-wrap rounded-lg border border-white/[0.05] bg-[#111111] px-3.5 py-2.5 text-xs leading-relaxed text-zinc-300">
                        {entry.answer}
                      </p>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
