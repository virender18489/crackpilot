/**
 * Server re-export of the minimal zero-rewrite transcript cleaner.
 */
export {
  deduplicateTranscriptText,
  detectProfileDomainKind,
  extractCleanInterviewQuestion,
  isValidSpokenQuestion,
  sanitizePhoneticQuestion,
  stripTrailingNoiseWords,
  type PhoneticProfileContext,
  type ProfileDomainKind,
} from "../src/lib/phoneticCleaner.ts";
