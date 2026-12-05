import crypto from "crypto";
import type { IncomingMessage } from "http";
import { getApps } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getDb } from "../api/_firebase.ts";
import {
  getWorkspaceCookieName,
  parseWorkspaceCookieHeader,
  verifyWorkspaceSessionToken,
} from "./userAuthStore.ts";
import {
  deleteAccountByToken,
  findAccountByEmail,
} from "./adminStore.ts";
import type {
  DemoBookingRecord,
  DemoBookingStatus,
  DemoConnectChannel,
  DemoPreferredLanguage,
  ExperienceRating,
  PublicReviewCard,
  ResponseSpeedUnit,
  SessionReviewRecord,
} from "../src/types.ts";

export const SESSION_REVIEWS_COLLECTION = "session_reviews";
export const DEMO_BOOKINGS_COLLECTION = "demo_bookings";

export const VALID_DEMO_TIME_SLOTS = [
  "09:00 AM - 12:00 PM IST",
  "12:00 PM - 03:00 PM IST",
  "03:00 PM - 06:00 PM IST",
  "06:00 PM - 09:00 PM IST",
] as const;

const VALID_EXPERIENCE_RATINGS = new Set<ExperienceRating>([
  "Excellent",
  "Good",
  "Average",
  "Poor",
]);

const VALID_DEMO_STATUSES = new Set<DemoBookingStatus>([
  "PENDING",
  "CONFIRMED",
  "COMPLETED",
  "CANCELLED",
]);

export interface AuthenticatedCaller {
  uid: string;
  email: string;
  name: string;
  firebaseUid?: string;
}

// Local in-memory fallback when Firestore credentials are not configured
const localReviews: SessionReviewRecord[] = [];
const localDemoBookings: DemoBookingRecord[] = [];

// Short public homepage reviews cache (30s TTL, immediately invalidated on mutations)
const PUBLIC_REVIEWS_CACHE_TTL_MS = 30_000;
let publicReviewsCache: {
  expiresAt: number;
  payload: {
    reviews: PublicReviewCard[];
    totalApprovedCount: number;
    averageRating: number;
  };
} | null = null;

export function invalidatePublicReviewsCache(): void {
  publicReviewsCache = null;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function cleanMultilineText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.trim().slice(0, maxLen);
}

function clampStars(raw: unknown, fallback = 5): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(5, Math.max(1, Math.round(num)));
}

function clampSpeedValue(raw: unknown, fallback = 200): number {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(10000, Math.max(1, Math.round(num * 10) / 10));
}

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function toPublicReviewCard(r: SessionReviewRecord): PublicReviewCard {
  const avg = Number(((r.helpfulnessStars + r.accuracyStars) / 2).toFixed(1));
  const resolvedName = r.userName || r.displayName || "Verified Candidate";
  const resolvedRole = r.userRole || r.roleTitle || "Verified Candidate";
  return {
    id: r.id,
    displayName: resolvedName,
    userName: resolvedName,
    roleTitle: resolvedRole,
    userRole: resolvedRole,
    headline: r.headline,
    experienceRating: r.experienceRating,
    helpfulnessStars: r.helpfulnessStars,
    accuracyStars: r.accuracyStars,
    averageStars: avg,
    responseSpeedValue: r.responseSpeedValue,
    responseSpeedUnit: r.responseSpeedUnit,
    comment: r.comment,
    createdAt: r.createdAt,
  };
}

function normalizeIsoDateString(raw: string): string | null {
  const trimmed = raw.trim();
  // Support YYYY-MM-DD (HTML date input) and DD-MM-YYYY
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    const dt = new Date(`${y}-${m}-${d}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return null;
    return `${y}-${m}-${d}`;
  }
  const dmyMatch = trimmed.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    const dt = new Date(`${y}-${m}-${d}T00:00:00Z`);
    if (Number.isNaN(dt.getTime())) return null;
    return `${y}-${m}-${d}`;
  }
  return null;
}

function isDateBeforeToday(isoDate: string): boolean {
  const now = new Date();
  const todayUtc = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1)
  );
  const candidate = new Date(`${isoDate}T00:00:00Z`);
  return candidate.getTime() < todayUtc.getTime();
}

/**
 * Resolves the authenticated CrackPilot user from either:
 * 1) Firebase Auth ID Token (`Authorization: Bearer <idToken>`)
 * 2) Signed HttpOnly Workspace Session Cookie (`crackpilot_user_session`)
 */
export async function resolveAuthenticatedCaller(
  req: IncomingMessage
): Promise<AuthenticatedCaller | null> {
  // 1. Check Authorization: Bearer <Firebase ID Token>
  const authHeader = String(req.headers.authorization || "").trim();
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token && token.length > 20 && getApps().length > 0) {
      try {
        const decoded = await getAuth().verifyIdToken(token);
        const email = (decoded.email || "").trim().toLowerCase();
        return {
          uid: decoded.uid,
          firebaseUid: decoded.uid,
          email,
          name: (decoded.name || email.split("@")[0] || "CrackPilot User").trim(),
        };
      } catch {
        // Fall through to workspace session cookie check
      }
    }
  }

  // 2. Check signed workspace session cookie
  const cookies = parseWorkspaceCookieHeader(req.headers.cookie);
  const verified = verifyWorkspaceSessionToken(cookies[getWorkspaceCookieName()]);
  if (verified.valid && verified.user) {
    return {
      uid: verified.user.id || verified.user.email.toLowerCase(),
      email: verified.user.email.toLowerCase(),
      name: verified.user.name || verified.user.email.split("@")[0] || "CrackPilot User",
    };
  }

  return null;
}

// =========================================================================
// SESSION REVIEWS (Firestore `session_reviews` + local fallback)
// =========================================================================

function normalizeStoredReview(
  data: Partial<SessionReviewRecord>,
  id: string
): SessionReviewRecord {
  const exp = VALID_EXPERIENCE_RATINGS.has(data.experienceRating as ExperienceRating)
    ? (data.experienceRating as ExperienceRating)
    : "Excellent";
  const unit: ResponseSpeedUnit = data.responseSpeedUnit === "s" ? "s" : "ms";
  const uid = String(data.uid || data.userId || "");
  const displayName =
    cleanText(data.displayName || data.userName, 80) || "CrackPilot User";
  const roleTitle =
    cleanText(data.roleTitle || data.userRole, 100) || "Verified Candidate";
  const published =
    typeof data.published === "boolean"
      ? data.published
      : data.showOnHomepage !== false && data.isApproved !== false;
  return {
    id,
    uid,
    userId: uid,
    displayName,
    userName: displayName,
    userEmail: String(data.userEmail || "").trim().toLowerCase(),
    roleTitle,
    userRole: roleTitle,
    headline: cleanText(data.headline, 120),
    experienceRating: exp,
    helpfulnessStars: clampStars(data.helpfulnessStars, 5),
    accuracyStars: clampStars(data.accuracyStars, 5),
    responseSpeedValue: clampSpeedValue(data.responseSpeedValue, 200),
    responseSpeedUnit: unit,
    comment: cleanMultilineText(data.comment, 1200),
    published,
    showOnHomepage: published,
    isApproved: published,
    createdAt:
      typeof data.createdAt === "string" && data.createdAt
        ? data.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof data.updatedAt === "string" && data.updatedAt
        ? data.updatedAt
        : undefined,
  };
}

export async function listPublicHomepageReviews(): Promise<{
  reviews: PublicReviewCard[];
  totalApprovedCount: number;
  averageRating: number;
}> {
  if (publicReviewsCache && publicReviewsCache.expiresAt > Date.now()) {
    return publicReviewsCache.payload;
  }

  const db = getDb();
  let allRecords: SessionReviewRecord[] = [];

  if (db) {
    try {
      const snap = await db
        .collection(SESSION_REVIEWS_COLLECTION)
        .limit(120)
        .get();
      allRecords = snap.docs.map((doc) =>
        normalizeStoredReview(doc.data() as Partial<SessionReviewRecord>, doc.id)
      );
    } catch (err) {
      console.warn(
        "[Crackpilot Reviews] Firestore read fallback:",
        err instanceof Error ? err.message : String(err)
      );
      allRecords = [...localReviews];
    }
  } else {
    allRecords = [...localReviews];
  }

  const approvedPublic = allRecords
    .filter((r) => r.published && r.comment.trim().length > 0)
    .sort((a, b) => {
      const timeDiff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      const avgA = (a.helpfulnessStars + a.accuracyStars) / 2;
      const avgB = (b.helpfulnessStars + b.accuracyStars) / 2;
      return avgB - avgA;
    });

  const cards = approvedPublic.map(toPublicReviewCard);
  const averageRating =
    cards.length > 0
      ? Number(
          (
            cards.reduce((sum, item) => sum + item.averageStars, 0) / cards.length
          ).toFixed(1)
        )
      : 4.9;

  const payload = {
    reviews: cards,
    totalApprovedCount: cards.length,
    averageRating,
  };

  publicReviewsCache = {
    expiresAt: Date.now() + PUBLIC_REVIEWS_CACHE_TTL_MS,
    payload,
  };

  return payload;
}

export async function listUserReviews(
  uid: string,
  email: string
): Promise<SessionReviewRecord[]> {
  const normEmail = email.trim().toLowerCase();
  const db = getDb();
  let all: SessionReviewRecord[] = [];

  if (db) {
    try {
      const snap = await db
        .collection(SESSION_REVIEWS_COLLECTION)
        .limit(200)
        .get();
      all = snap.docs.map((doc) =>
        normalizeStoredReview(doc.data() as Partial<SessionReviewRecord>, doc.id)
      );
    } catch {
      all = [...localReviews];
    }
  } else {
    all = [...localReviews];
  }

  return all
    .filter(
      (r) =>
        (uid && r.uid === uid) ||
        (normEmail && r.userEmail.toLowerCase() === normEmail)
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function listAllReviewsForAdmin(): Promise<SessionReviewRecord[]> {
  const db = getDb();
  let all: SessionReviewRecord[] = [];

  if (db) {
    try {
      const snap = await db
        .collection(SESSION_REVIEWS_COLLECTION)
        .limit(300)
        .get();
      all = snap.docs.map((doc) =>
        normalizeStoredReview(doc.data() as Partial<SessionReviewRecord>, doc.id)
      );
    } catch {
      all = [...localReviews];
    }
  } else {
    all = [...localReviews];
  }

  return all.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function createSessionReview(
  caller: AuthenticatedCaller,
  input: {
    displayName?: unknown;
    userName?: unknown;
    roleTitle?: unknown;
    userRole?: unknown;
    headline?: unknown;
    experienceRating?: unknown;
    helpfulnessStars?: unknown;
    accuracyStars?: unknown;
    responseSpeedValue?: unknown;
    responseSpeedUnit?: unknown;
    comment?: unknown;
    published?: unknown;
    showOnHomepage?: unknown;
  }
): Promise<
  | { ok: true; review: SessionReviewRecord }
  | { ok: false; status: number; error: string }
> {
  const displayName = cleanText(
    input.displayName || input.userName || caller.name,
    80
  );
  const roleTitle =
    cleanText(input.roleTitle || input.userRole, 100) || "Verified Candidate";
  const headline = cleanText(input.headline, 120);
  const comment = cleanMultilineText(input.comment, 1200);
  const experienceRating = VALID_EXPERIENCE_RATINGS.has(
    input.experienceRating as ExperienceRating
  )
    ? (input.experienceRating as ExperienceRating)
    : "Excellent";
  const helpfulnessStars = clampStars(input.helpfulnessStars, 5);
  const accuracyStars = clampStars(input.accuracyStars, 5);
  const responseSpeedValue = clampSpeedValue(input.responseSpeedValue, 200);
  const responseSpeedUnit: ResponseSpeedUnit =
    input.responseSpeedUnit === "s" ? "s" : "ms";
  const published =
    input.published !== false && input.showOnHomepage !== false;

  if (!displayName || displayName.length < 2) {
    return { ok: false, status: 400, error: "Display Name is required (at least 2 characters)." };
  }
  if (!comment || comment.length < 10) {
    return {
      ok: false,
      status: 400,
      error: "Please share at least 10 characters in your review.",
    };
  }

  const nowIso = new Date().toISOString();
  const id = `rev_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  const record: SessionReviewRecord = {
    id,
    uid: caller.uid,
    userId: caller.uid,
    displayName,
    userName: displayName,
    userEmail: caller.email,
    roleTitle,
    userRole: roleTitle,
    headline,
    experienceRating,
    helpfulnessStars,
    accuracyStars,
    responseSpeedValue,
    responseSpeedUnit,
    comment,
    published,
    showOnHomepage: published,
    isApproved: published,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const db = getDb();
  if (db) {
    await db.collection(SESSION_REVIEWS_COLLECTION).doc(id).set(record);
  }
  localReviews.unshift(record);
  if (localReviews.length > 300) localReviews.pop();

  invalidatePublicReviewsCache();
  return { ok: true, review: record };
}

export async function updateReviewModerationAdmin(
  reviewId: string,
  patch: { published?: boolean; showOnHomepage?: boolean; isApproved?: boolean }
): Promise<
  | { ok: true; review: SessionReviewRecord }
  | { ok: false; status: number; error: string }
> {
  const cleanId = reviewId.trim();
  if (!cleanId) return { ok: false, status: 400, error: "Review ID is required." };

  const updates: Partial<SessionReviewRecord> = {
    updatedAt: new Date().toISOString(),
  };
  if (typeof patch.published === "boolean") {
    updates.published = patch.published;
    updates.showOnHomepage = patch.published;
    updates.isApproved = patch.published;
  } else {
    if (typeof patch.showOnHomepage === "boolean") {
      updates.showOnHomepage = patch.showOnHomepage;
      updates.published = patch.showOnHomepage;
      if (patch.showOnHomepage && patch.isApproved === undefined) {
        updates.isApproved = true;
      }
    }
    if (typeof patch.isApproved === "boolean") {
      updates.isApproved = patch.isApproved;
      if (typeof updates.published !== "boolean") {
        updates.published = patch.isApproved;
      }
    }
  }

  const db = getDb();
  let updatedRecord: SessionReviewRecord | null = null;

  if (db) {
    const ref = db.collection(SESSION_REVIEWS_COLLECTION).doc(cleanId);
    const snap = await ref.get();
    if (!snap.exists) {
      return { ok: false, status: 404, error: "Review not found." };
    }
    await ref.set(updates, { merge: true });
    const merged = {
      ...(snap.data() as Partial<SessionReviewRecord>),
      ...updates,
    };
    updatedRecord = normalizeStoredReview(merged, cleanId);
  }

  const localIdx = localReviews.findIndex((r) => r.id === cleanId);
  if (localIdx >= 0) {
    localReviews[localIdx] = normalizeStoredReview(
      { ...localReviews[localIdx], ...updates },
      cleanId
    );
    if (!updatedRecord) updatedRecord = localReviews[localIdx];
  }

  if (!updatedRecord) {
    return { ok: false, status: 404, error: "Review not found." };
  }

  invalidatePublicReviewsCache();
  return { ok: true, review: updatedRecord };
}

export async function deleteReviewAdmin(
  reviewId: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const cleanId = reviewId.trim();
  if (!cleanId) return { ok: false, status: 400, error: "Review ID is required." };

  const db = getDb();
  let deleted = false;

  if (db) {
    const ref = db.collection(SESSION_REVIEWS_COLLECTION).doc(cleanId);
    const snap = await ref.get();
    if (snap.exists) {
      await ref.delete();
      deleted = true;
    }
  }

  const localIdx = localReviews.findIndex((r) => r.id === cleanId);
  if (localIdx >= 0) {
    localReviews.splice(localIdx, 1);
    deleted = true;
  }

  invalidatePublicReviewsCache();
  if (!deleted) {
    return { ok: false, status: 404, error: "Review not found." };
  }
  return { ok: true };
}

// =========================================================================
// DEMO BOOKINGS (Firestore `demo_bookings` + local fallback)
// =========================================================================

function normalizeStoredDemoBooking(
  data: Partial<DemoBookingRecord>,
  id: string
): DemoBookingRecord {
  const status = VALID_DEMO_STATUSES.has(data.status as DemoBookingStatus)
    ? (data.status as DemoBookingStatus)
    : "PENDING";
  const connectThrough: DemoConnectChannel =
    data.connectThrough === "WhatsApp" ? "WhatsApp" : "Google Meet";
  const preferredLanguage: DemoPreferredLanguage =
    data.preferredLanguage === "Hindi" ? "Hindi" : "English";

  return {
    id,
    uid: String(data.uid || ""),
    userName: cleanText(data.userName, 80) || "CrackPilot User",
    userEmail: String(data.userEmail || "").trim().toLowerCase(),
    preferredDate: String(data.preferredDate || ""),
    timeSlot: cleanText(data.timeSlot, 60) || VALID_DEMO_TIME_SLOTS[0],
    connectThrough,
    phone: cleanText(data.phone, 32),
    preferredLanguage,
    notes: cleanMultilineText(data.notes, 1200),
    status,
    meetingLink: cleanText(data.meetingLink, 300),
    createdAt:
      typeof data.createdAt === "string" && data.createdAt
        ? data.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof data.updatedAt === "string" && data.updatedAt
        ? data.updatedAt
        : new Date().toISOString(),
  };
}

export async function listUserDemoBookings(
  uid: string,
  email: string
): Promise<DemoBookingRecord[]> {
  const normEmail = email.trim().toLowerCase();
  const db = getDb();
  let all: DemoBookingRecord[] = [];

  if (db) {
    try {
      const snap = await db
        .collection(DEMO_BOOKINGS_COLLECTION)
        .limit(200)
        .get();
      all = snap.docs.map((doc) =>
        normalizeStoredDemoBooking(doc.data() as Partial<DemoBookingRecord>, doc.id)
      );
    } catch {
      all = [...localDemoBookings];
    }
  } else {
    all = [...localDemoBookings];
  }

  return all
    .filter(
      (b) =>
        (uid && b.uid === uid) ||
        (normEmail && b.userEmail.toLowerCase() === normEmail)
    )
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function listAllDemoBookingsForAdmin(): Promise<DemoBookingRecord[]> {
  const db = getDb();
  let all: DemoBookingRecord[] = [];

  if (db) {
    try {
      const snap = await db
        .collection(DEMO_BOOKINGS_COLLECTION)
        .limit(300)
        .get();
      all = snap.docs.map((doc) =>
        normalizeStoredDemoBooking(doc.data() as Partial<DemoBookingRecord>, doc.id)
      );
    } catch {
      all = [...localDemoBookings];
    }
  } else {
    all = [...localDemoBookings];
  }

  return all.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function createDemoBooking(
  caller: AuthenticatedCaller,
  input: {
    preferredDate?: unknown;
    timeSlot?: unknown;
    connectThrough?: unknown;
    phone?: unknown;
    preferredLanguage?: unknown;
    notes?: unknown;
    robotVerified?: unknown;
  }
): Promise<
  | { ok: true; booking: DemoBookingRecord }
  | { ok: false; status: number; error: string }
> {
  if (input.robotVerified !== true) {
    return {
      ok: false,
      status: 400,
      error: "Please verify that you are not a robot before booking.",
    };
  }

  const normalizedDate = normalizeIsoDateString(String(input.preferredDate || ""));
  if (!normalizedDate) {
    return { ok: false, status: 400, error: "Please select a valid Preferred Date." };
  }
  if (isDateBeforeToday(normalizedDate)) {
    return {
      ok: false,
      status: 400,
      error: "Preferred Date cannot be in the past.",
    };
  }

  const timeSlot = cleanText(input.timeSlot, 60);
  if (
    !VALID_DEMO_TIME_SLOTS.includes(
      timeSlot as (typeof VALID_DEMO_TIME_SLOTS)[number]
    )
  ) {
    return { ok: false, status: 400, error: "Please select a valid 3-hour time slot." };
  }

  const connectThrough: DemoConnectChannel =
    input.connectThrough === "WhatsApp" ? "WhatsApp" : "Google Meet";
  const phone = cleanText(input.phone, 32);
  const preferredLanguage: DemoPreferredLanguage =
    input.preferredLanguage === "Hindi" ? "Hindi" : "English";
  const notes = cleanMultilineText(input.notes, 1200);

  if (!notes || notes.length < 5) {
    return {
      ok: false,
      status: 400,
      error: "Please tell us what you would like to see during the demo.",
    };
  }

  const nowIso = new Date().toISOString();
  const id = `demo_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

  const record: DemoBookingRecord = {
    id,
    uid: caller.uid,
    userName: caller.name,
    userEmail: caller.email,
    preferredDate: normalizedDate,
    timeSlot,
    connectThrough,
    phone,
    preferredLanguage,
    notes,
    status: "PENDING",
    meetingLink: "",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const db = getDb();
  if (db) {
    await db.collection(DEMO_BOOKINGS_COLLECTION).doc(id).set(record);
  }
  localDemoBookings.unshift(record);
  if (localDemoBookings.length > 300) localDemoBookings.pop();

  return { ok: true, booking: record };
}

export async function updateDemoBookingAdmin(
  bookingId: string,
  patch: { status?: unknown; meetingLink?: unknown }
): Promise<
  | { ok: true; booking: DemoBookingRecord }
  | { ok: false; status: number; error: string }
> {
  const cleanId = bookingId.trim();
  if (!cleanId) return { ok: false, status: 400, error: "Booking ID is required." };

  const updates: Partial<DemoBookingRecord> = {
    updatedAt: new Date().toISOString(),
  };

  if (patch.status !== undefined) {
    if (!VALID_DEMO_STATUSES.has(patch.status as DemoBookingStatus)) {
      return { ok: false, status: 400, error: "Invalid demo booking status." };
    }
    updates.status = patch.status as DemoBookingStatus;
  }

  if (patch.meetingLink !== undefined) {
    const link = cleanText(patch.meetingLink, 300);
    if (link && !isSafeHttpUrl(link)) {
      return {
        ok: false,
        status: 400,
        error: "Meeting link must be a valid https:// or http:// URL.",
      };
    }
    updates.meetingLink = link;
  }

  const db = getDb();
  let updatedRecord: DemoBookingRecord | null = null;

  if (db) {
    const ref = db.collection(DEMO_BOOKINGS_COLLECTION).doc(cleanId);
    const snap = await ref.get();
    if (!snap.exists) {
      return { ok: false, status: 404, error: "Demo booking not found." };
    }
    await ref.set(updates, { merge: true });
    const merged = {
      ...(snap.data() as Partial<DemoBookingRecord>),
      ...updates,
    };
    updatedRecord = normalizeStoredDemoBooking(merged, cleanId);
  }

  const localIdx = localDemoBookings.findIndex((b) => b.id === cleanId);
  if (localIdx >= 0) {
    localDemoBookings[localIdx] = normalizeStoredDemoBooking(
      { ...localDemoBookings[localIdx], ...updates },
      cleanId
    );
    if (!updatedRecord) updatedRecord = localDemoBookings[localIdx];
  }

  if (!updatedRecord) {
    return { ok: false, status: 404, error: "Demo booking not found." };
  }

  return { ok: true, booking: updatedRecord };
}

// =========================================================================
// CASCADING ACCOUNT DELETION
// =========================================================================

async function deleteMatchingFirestoreDocs(
  collectionName: string,
  uid: string,
  email: string
): Promise<number> {
  const db = getDb();
  if (!db) return 0;

  const docRefs = new Map<string, FirebaseFirestore.DocumentReference>();
  const coll = db.collection(collectionName);

  // Direct doc ID lookup for uid or email keyed collections
  for (const directId of [uid, email].filter(Boolean)) {
    try {
      const directSnap = await coll.doc(directId).get();
      if (directSnap.exists) {
        docRefs.set(directSnap.id, directSnap.ref);
      }
    } catch {
      // Ignore invalid doc IDs or missing docs
    }
  }

  // Field queries matching uid / userId / email / userEmail
  const queries: Array<[string, string]> = [];
  if (uid) {
    queries.push(["uid", uid], ["userId", uid]);
  }
  if (email) {
    queries.push(["email", email], ["userEmail", email]);
  }

  for (const [field, value] of queries) {
    try {
      const snap = await coll.where(field, "==", value).limit(200).get();
      for (const doc of snap.docs) {
        docRefs.set(doc.id, doc.ref);
      }
    } catch {
      // Collection may not exist or index may not apply; skip safely
    }
  }

  if (docRefs.size === 0) return 0;

  let deletedCount = 0;
  const refs = Array.from(docRefs.values());
  // Delete in Firestore batches of 400
  for (let i = 0; i < refs.length; i += 400) {
    const chunk = refs.slice(i, i + 400);
    const batch = db.batch();
    for (const ref of chunk) {
      batch.delete(ref);
    }
    await batch.commit();
    deletedCount += chunk.length;
  }

  return deletedCount;
}

export async function cascadeDeleteUserAccount(
  caller: AuthenticatedCaller
): Promise<{
  ok: true;
  deletedCollections: Record<string, number>;
  firebaseAuthDeleted: boolean;
}> {
  const uid = caller.uid.trim();
  const email = caller.email.trim().toLowerCase();

  const collectionsToPurge = [
    "users",
    "sessions",
    "session_history",
    "interview_sessions",
    "target_profiles",
    "knowledge_engine",
    "session_reviews",
    "demo_bookings",
    "support_tickets",
    "workspace_users",
  ];

  const deletedCollections: Record<string, number> = {};
  await Promise.all(
    collectionsToPurge.map(async (collName) => {
      try {
        deletedCollections[collName] = await deleteMatchingFirestoreDocs(
          collName,
          uid,
          email
        );
      } catch {
        deletedCollections[collName] = 0;
      }
    })
  );

  // Clean in-memory fallback stores
  for (let i = localReviews.length - 1; i >= 0; i--) {
    if (localReviews[i].uid === uid || localReviews[i].userEmail === email) {
      localReviews.splice(i, 1);
    }
  }
  for (let i = localDemoBookings.length - 1; i >= 0; i--) {
    if (
      localDemoBookings[i].uid === uid ||
      localDemoBookings[i].userEmail === email
    ) {
      localDemoBookings.splice(i, 1);
    }
  }
  invalidatePublicReviewsCache();

  // Clean local managed token account if present
  if (email) {
    try {
      const acct = findAccountByEmail(email);
      if (acct?.token) {
        deleteAccountByToken(acct.token);
      }
    } catch {
      // Ignore local cleanup error
    }
  }

  // Delete Firebase Auth user if Firebase Admin Auth is initialized
  let firebaseAuthDeleted = false;
  if (getApps().length > 0) {
    try {
      const auth = getAuth();
      if (caller.firebaseUid) {
        await auth.deleteUser(caller.firebaseUid);
        firebaseAuthDeleted = true;
      } else if (email) {
        const fbUser = await auth.getUserByEmail(email).catch(() => null);
        if (fbUser?.uid) {
          await auth.deleteUser(fbUser.uid);
          firebaseAuthDeleted = true;
        }
      }
    } catch {
      // Ignore auth/user-not-found or non-Firebase-Auth accounts
    }
  }

  return {
    ok: true,
    deletedCollections,
    firebaseAuthDeleted,
  };
}
