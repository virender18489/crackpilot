/**
 * Server re-export of the shared domain-aware phonetic & trailing-noise cleaner
 * so client overlay Q-cards and backend LLM/STT endpoints stay 100% in sync.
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
