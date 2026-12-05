/**
 * Single source of truth for CrackPilot's active answer prompt version.
 * Bump PROMPT_VERSION whenever the answer system prompt changes so cached or
 * saved answers generated under an older prompt are never reused.
 */
export const PROMPT_VERSION = "p3" as const;

export const PROMPT_VERSION_STORAGE_KEY = "crackpilot_prompt_version";
export const USE_SAVED_ANSWERS_STORAGE_KEY = "crackpilot_use_saved_answers";
