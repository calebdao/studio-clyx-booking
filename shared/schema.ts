import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

// Legacy users table (template) — keep for compatibility, unused.
export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  password: text("password").notNull(),
});

export const insertUserSchema = createInsertSchema(users).pick({
  username: true,
  password: true,
});

export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof users.$inferSelect;

// ----- Studio Clyx bookings -----

export const bookings = sqliteTable("bookings", {
  id: text("id").primaryKey(),
  spaceId: text("space_id").notNull(), // studio-1 | studio-2 | studio-3 | lincoln-apartment
  activityId: text("activity_id").notNull(), // production | meeting | event
  start: text("start").notNull(), // ISO string
  end: text("end").notNull(), // ISO string
  status: text("status").notNull(), // held | pending | confirmed | rejected
  guestFirstName: text("guest_first_name").notNull(),
  guestLastName: text("guest_last_name").notNull(),
  guestEmail: text("guest_email").notNull(),
  guestPhone: text("guest_phone"),
  guestCount: integer("guest_count").notNull().default(1),
  // Free-text "what are you planning?" the guest writes at booking time.
  // Nullable: rows created before this field existed don't have one.
  activityNote: text("activity_note"),
  alcohol: integer("alcohol", { mode: "boolean" }).notNull().default(false),
  addons: text("addons"), // JSON-encoded SelectedAddOn[]
  holdExpiresAt: integer("hold_expires_at"), // epoch ms
  holdActive: integer("hold_active", { mode: "boolean" }).notNull().default(true),
  // Outside standard hours this booking is a REQUEST: it holds the slot but
  // can't confirm itself, and no money moves until an operator accepts.
  requiresApproval: integer("requires_approval", { mode: "boolean" })
    .notNull()
    .default(false),
  approvedAt: integer("approved_at"), // epoch ms the operator accepted the request
  // Card requests are authorised, not charged (Stripe capture_method: manual).
  // Set when the authorisation succeeds; capture happens on approval.
  cardAuthorizedAt: integer("card_authorized_at"),
  reminderSentAt: integer("reminder_sent_at"), // epoch ms when owner reminder was sent
  googleEventId: text("google_event_id"), // tentative or confirmed event id (last known)
  googleCalendarId: text("google_calendar_id"), // calendar the event lives on
  paymentMethod: text("payment_method").notNull().default("zelle"), // zelle | card
  promoCode: text("promo_code"), // applied promo code (e.g. JULY4WEEK), null if none
  cardFeeAmount: real("card_fee_amount").notNull().default(0), // Stripe surcharge passed to customer
  // The nightly rate actually charged on THIS stay booking, locked in at
  // creation. The Lincoln Pricing admin tab lets the rate change at any time,
  // so re-deriving a stay's total from the CURRENT setting later (emails,
  // admin display) would silently show the wrong number the moment the rate
  // is ever changed. Null for every non-stay booking.
  stayNightlyRate: real("stay_nightly_rate"),
  paidAt: integer("paid_at"), // epoch ms when payment cleared (Stripe webhook only; Zelle stays null)
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  createdAt: integer("created_at").notNull(),
  source: text("source").notNull().default("internal"), // internal | peerspace | giggster | google
});

export type BookingRow = typeof bookings.$inferSelect;

// ----- Add-on catalog -----

export const addOnCatalog = sqliteTable("addon_catalog", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  price: real("price").notNull(),
  priceType: text("price_type").notNull().default("per_item"), // per_item | flat
  imageUrl: text("image_url"),
  quantityAvailable: integer("quantity_available"), // null = unspecified
  category: text("category"), // furniture | grip | lighting | expendables | computers | null
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at").notNull(),
});

export type AddOnCatalogRow = typeof addOnCatalog.$inferSelect;

// Add-on categories (shown as tabs on the booking page).
export const ADDON_CATEGORIES = [
  "furniture",
  "grip",
  "lighting",
  "expendables",
  "computers",
  "production",
  "camera-video",
  "sound",
] as const;
export type AddOnCategory = (typeof ADDON_CATEGORIES)[number];
export const ADDON_CATEGORY_LABELS: Record<AddOnCategory, string> = {
  furniture: "Furniture",
  grip: "Grip",
  lighting: "Lighting",
  expendables: "Expendables",
  computers: "Computers",
  production: "Production",
  "camera-video": "Camera + Video Accessories",
  sound: "Sound",
};
// Fallback bucket for items with no category set yet.
export const ADDON_CATEGORY_UNCATEGORIZED = "other";

export const addOnDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  price: z.number(),
  priceType: z.enum(["per_item", "flat"]),
  imageUrl: z.string().nullable().optional(),
  quantityAvailable: z.number().nullable().optional(),
  category: z.enum(ADDON_CATEGORIES).nullable().optional(),
  active: z.boolean(),
  sortOrder: z.number().optional(),
});
export type AddOnDto = z.infer<typeof addOnDtoSchema>;

export const createAddOnSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().max(500).optional().nullable(),
  price: z.number().min(0).max(100000),
  priceType: z.enum(["per_item", "flat"]).default("per_item"),
  imageUrl: z.string().trim().url().optional().nullable().or(z.literal("")),
  quantityAvailable: z.number().int().min(0).optional().nullable(),
  category: z.enum(ADDON_CATEGORIES).optional().nullable(),
  active: z.boolean().default(true),
});
export type CreateAddOnInput = z.infer<typeof createAddOnSchema>;

export const updateAddOnSchema = createAddOnSchema.partial();
export type UpdateAddOnInput = z.infer<typeof updateAddOnSchema>;

// Selected add-on on a booking (stored in the booking row as JSON).
export const selectedAddOnSchema = z.object({
  addOnId: z.string(),
  name: z.string(),
  price: z.number(),
  priceType: z.enum(["per_item", "flat"]),
  quantity: z.number().int().min(1).max(999),
  lineTotal: z.number(),
});
export type SelectedAddOn = z.infer<typeof selectedAddOnSchema>;

// Pricing constants (kept in sync with client/src/lib/booking-data.ts)
export const GUEST_MIN = 1;
export const GUEST_MAX = 40;
export const GUEST_TIER_15_RATE = 0; // 1–15 guests
export const GUEST_TIER_25_RATE = 10; // 16–25 guests, $/hr
export const GUEST_TIER_40_RATE = 20; // 26–40 guests, $/hr
export const EVENT_CLEANING_FEE = 75;
export const ALCOHOL_FEE = 50;

// "What are you planning?" free-text limits. The max is 500 because card
// bookings carry this through Stripe PaymentIntent metadata, where each value
// is capped at 500 chars — keeping it under that avoids the chunk-and-reassemble
// dance the add-ons need (see server/stripe.ts encodeAddonsMetadata).
export const ACTIVITY_NOTE_MIN = 25;
export const ACTIVITY_NOTE_MAX = 500;

// Stripe domestic-card fees (US): 2.9% + $0.30 per successful charge.
// We gross up so the customer absorbs the fee and the merchant nets the
// original booking total. Formula: gross = (base + 0.30) / (1 - 0.029).
// surcharge = gross - base. Numbers are kept here as a single source of
// truth so client preview and server-authoritative math always agree.
export const STRIPE_FEE_PERCENT = 0.029;
export const STRIPE_FEE_FIXED = 0.3;

export function computeCardSurcharge(baseTotal: number): number {
  if (!Number.isFinite(baseTotal) || baseTotal <= 0) return 0;
  const gross = (baseTotal + STRIPE_FEE_FIXED) / (1 - STRIPE_FEE_PERCENT);
  return Math.round((gross - baseTotal) * 100) / 100;
}

export function guestSurchargeRate(count: number): number {
  if (count <= 15) return GUEST_TIER_15_RATE;
  if (count <= 25) return GUEST_TIER_25_RATE;
  if (count <= GUEST_MAX) return GUEST_TIER_40_RATE;
  return GUEST_TIER_40_RATE;
}

// ----- Promo codes -----
// The PROMOS table is the single source of truth, shared by the client preview,
// the server-authoritative math, and the confirmation email. Every promo
// discounts the hourly ROOM RATE only (base — never the guest surcharge, fees,
// or add-ons). A promo is either `percent` off or a `flatRate` target hourly
// rate, may be limited to certain `activityIds`, and may be gated to an NY-local
// session-date window (`sessionStart`/`sessionEnd`, both inclusive). To add or
// change a code, edit this list — nothing else needs to change.
export interface PromoRule {
  code: string; // what the guest types (matched case-insensitively)
  label: string; // human-readable name for messages/receipts
  percent?: number; // percent off the base room rate
  flatRate?: number; // OR: set the eligible activity's hourly rate to this ($/hr)
  freeHours?: number; // OR: discount this many hours' worth of the room rate
  minHours?: number; // booking must be at least this long to qualify (with freeHours)
  activityIds?: string[]; // limit to these activities; omit = any activity
  sessionStart?: string; // NY date (YYYY-MM-DD) inclusive lower bound; omit = none
  sessionEnd?: string; // NY date inclusive upper bound; omit = never expires
  // Redeemable once PER CUSTOMER (by email), not once globally — a different
  // guest gets their own use. Enforced server-side only (it requires reading
  // other bookings, which this pure module can't do) — see
  // server/promo-redemption.ts. "Redeemed" means some OTHER booking from the
  // SAME email currently references this code and isn't rejected or an
  // expired hold, so a lapsed hold frees it again for that guest with no
  // cleanup job needed.
  singleUse?: boolean;
}

export const PROMOS: PromoRule[] = [
  {
    code: "JULY4WEEK",
    label: "Independence Day Week",
    percent: 15,
    sessionStart: "2026-06-29",
    sessionEnd: "2026-07-05",
  },
  {
    // $50/hr production rate (base is $60/hr). Production bookings only; the
    // guest surcharge and any fees still apply on top. No expiration.
    // Guests type "production50" (matched case-insensitively).
    code: "PRODUCTION50",
    label: "Production $50/hr",
    flatRate: 50,
    activityIds: ["production"],
  },
  {
    // One hour off the room rate on a 3+ hour booking, any activity, no
    // expiration. Single-use: once one booking holds or has used this code,
    // it stops applying for anyone else until that booking is rejected/expires.
    code: "FREEHOUR",
    label: "First Hour Free",
    freeHours: 1,
    minHours: 3,
    singleUse: true,
  },
];

function findPromo(rawCode: string | null | undefined): PromoRule | null {
  const code = (rawCode ?? "").trim().toUpperCase();
  if (!code) return null;
  return PROMOS.find((p) => p.code.toUpperCase() === code) ?? null;
}

/** True when a matched code is marked single-use. Unknown codes are not. */
export function isPromoSingleUse(code: string): boolean {
  return Boolean(findPromo(code)?.singleUse);
}

// The Independence Day code still drives the booking-page banner/autofill; these
// aliases keep that UI unchanged. All pricing math flows through the PROMOS table.
export const PROMO_CODE = "JULY4WEEK";
export const PROMO_PERCENT = 15;
export const PROMO_LABEL = "Independence Day Week";
export const PROMO_SESSION_START = "2026-06-29"; // NY date, inclusive
export const PROMO_SESSION_END = "2026-07-05"; // NY date, inclusive

// NY-local calendar date (YYYY-MM-DD) of an ISO instant. en-CA renders ISO order.
function nyDateStr(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

// Whether the promo is still worth advertising — true through the end of the
// session window (after that no bookable session can fall inside it). Drives the
// booking-page banner so it disappears on its own once the promo is over.
export function promoIsActive(now: Date = new Date()): boolean {
  const today = nyDateStr(now.toISOString());
  return today !== null && today <= PROMO_SESSION_END;
}

export interface PromoEvaluation {
  applied: boolean;
  code: string; // normalized matched code, else ""
  label: string; // promo label when applied, else ""
  detail: string; // short receipt detail, e.g. "−15% room rate" or "$50/hr room rate"
  reason: string; // human-readable success/why-not message
}

// Pretty "Jun 29, 2026" for a YYYY-MM-DD promo-window bound (noon avoids TZ edges).
function fmtPromoDate(day: string): string {
  const d = new Date(`${day}T12:00:00`);
  if (Number.isNaN(d.getTime())) return day;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(d);
}

function activityName(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

function promoDetail(promo: PromoRule): string {
  if (typeof promo.percent === "number") return `−${promo.percent}% room rate`;
  if (typeof promo.flatRate === "number") return `$${promo.flatRate}/hr room rate`;
  if (typeof promo.freeHours === "number")
    return `${promo.freeHours} hr${promo.freeHours === 1 ? "" : "s"} free`;
  return "";
}

// Evaluate a typed promo code against a session start (and activity, when the
// promo is activity-restricted). Case-insensitive. Pure — no money math.
export function evaluatePromo(
  rawCode: string | null | undefined,
  startIso: string,
  activityId?: string | null,
  /** Total booked hours. Required to evaluate a `minHours`-gated promo; a
   *  promo with no minHours ignores this. */
  hours?: number
): PromoEvaluation {
  const none = (reason = ""): PromoEvaluation => ({
    applied: false,
    code: "",
    label: "",
    detail: "",
    reason,
  });
  const code = (rawCode ?? "").trim().toUpperCase();
  if (!code) return none("");
  const promo = findPromo(code);
  if (!promo) return none("That promo code isn’t valid.");
  const day = nyDateStr(startIso);
  if (!day) return none("Couldn’t read the booking date.");
  if (
    (promo.sessionStart && day < promo.sessionStart) ||
    (promo.sessionEnd && day > promo.sessionEnd)
  ) {
    const range =
      promo.sessionStart && promo.sessionEnd
        ? `${fmtPromoDate(promo.sessionStart)}–${fmtPromoDate(promo.sessionEnd)}`
        : promo.sessionStart
        ? `on or after ${fmtPromoDate(promo.sessionStart)}`
        : `on or before ${fmtPromoDate(promo.sessionEnd!)}`;
    return none(`${promo.label}: applies only to sessions ${range}.`);
  }
  if (
    promo.activityIds &&
    (activityId == null || !promo.activityIds.includes(activityId))
  ) {
    const names = promo.activityIds.map(activityName).join(" or ");
    return none(`${promo.label}: applies to ${names} bookings only.`);
  }
  if (
    typeof promo.minHours === "number" &&
    (hours == null || hours < promo.minHours)
  ) {
    return none(
      `${promo.label}: requires a booking of at least ${promo.minHours} hour${
        promo.minHours === 1 ? "" : "s"
      }.`
    );
  }
  return {
    applied: true,
    code: promo.code,
    label: promo.label,
    detail: promoDetail(promo),
    reason: `${promo.label} applied.`,
  };
}

export interface PromoResult extends PromoEvaluation {
  discount: number; // dollar discount off the base room rate, rounded to cents
}

// Evaluate + compute the dollar discount in one call. `base` is the room charge
// (activity rate × hours); `hours` is needed for flat-rate promos. This is the
// single money entry point shared by client preview and server math, so the two
// never diverge. Returns discount 0 (and applied=false) when the code doesn't
// apply or wouldn't actually lower the price.
export function applyPromo(args: {
  base: number;
  hours: number;
  activityId?: string | null;
  rawCode: string | null | undefined;
  startIso: string;
}): PromoResult {
  const e = evaluatePromo(args.rawCode, args.startIso, args.activityId, args.hours);
  if (!e.applied) return { ...e, discount: 0 };
  const promo = findPromo(e.code)!;
  let discount = 0;
  if (typeof promo.percent === "number") {
    discount = Math.round(args.base * promo.percent) / 100;
  } else if (typeof promo.flatRate === "number") {
    // Set the eligible activity's hourly rate to flatRate; the discount is the
    // gap from the original base. Never negative (a promo can't upcharge).
    const target = Math.round(promo.flatRate * args.hours * 100) / 100;
    discount = Math.max(0, Math.round((args.base - target) * 100) / 100);
  } else if (typeof promo.freeHours === "number" && args.hours > 0) {
    // Discount N hours' worth of the effective room rate (base / hours), capped
    // at the booking's actual length so freeHours can't exceed what was booked.
    const effectiveRate = args.base / args.hours;
    const freeAmount = Math.min(promo.freeHours, args.hours) * effectiveRate;
    discount = Math.max(0, Math.round(freeAmount * 100) / 100);
  }
  return { ...e, applied: discount > 0, discount };
}

// Public Booking shape used by the client API (matches existing client booking-data.ts shape)
export const bookingDtoSchema = z.object({
  id: z.string(),
  spaceId: z.enum(["studio-1", "studio-2", "studio-3", "lincoln-apartment"]),
  activityId: z.enum(["production", "meeting", "event", "stay"]),
  start: z.string(),
  end: z.string(),
  status: z.enum(["held", "pending", "confirmed", "rejected"]),
  guest: z.object({
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
    phone: z.string().optional(),
  }),
  guestCount: z.number().int().min(1).max(GUEST_MAX),
  // Optional on the DTO (legacy rows predate the field), required on create.
  activityNote: z.string().optional(),
  alcohol: z.boolean(),
  addons: z.array(selectedAddOnSchema).default([]),
  holdExpiresAt: z.number().optional(),
  holdActive: z.boolean().optional(),
  requiresApproval: z.boolean().optional(),
  approvedAt: z.number().optional(),
  cardAuthorizedAt: z.number().optional(),
  reminderSentAt: z.number().optional(),
  googleEventId: z.string().optional(),
  googleCalendarId: z.string().optional(),
  paymentMethod: z.enum(["zelle", "card"]).default("zelle"),
  promoCode: z.string().optional(),
  cardFeeAmount: z.number().default(0),
  stayNightlyRate: z.number().optional(),
  paidAt: z.number().optional(),
  stripePaymentIntentId: z.string().optional(),
  createdAt: z.number(),
  source: z.enum(["internal", "peerspace", "giggster", "google"]).optional(),
});
export type BookingDto = z.infer<typeof bookingDtoSchema>;

// Schema for creating a booking via the public API (always creates a "held" booking)
export const createHoldSchema = z.object({
  spaceId: z.enum(["studio-1", "studio-2", "studio-3", "lincoln-apartment"]),
  activityId: z.enum(["production", "meeting", "event", "stay"]),
  // For a "stay" booking, start/end are still required (so the client's own
  // live preview has an instant to compute against), but the SERVER never
  // trusts them — it independently re-derives the actual check-in/check-out
  // instants from checkInDate/checkOutDate via validateStayDates (fixed 3pm/
  // 11am NY check-in/out hours, not something a client gets to pick) and
  // ignores whatever start/end was submitted. This is the same principle as
  // promo codes and pricing being re-derived server-side rather than trusted.
  start: z.string(),
  end: z.string(),
  // Only present (and only used) when activityId === "stay".
  checkInDate: z.string().optional(),
  checkOutDate: z.string().optional(),
  guest: z.object({
    firstName: z.string().trim().min(1),
    lastName: z.string().trim().min(1),
    email: z.string().email(),
    phone: z.string().optional(),
  }),
  guestCount: z.number().int().min(GUEST_MIN).max(GUEST_MAX),
  // Required: the guest must tell us what the space is for. Enforced here so a
  // booking can't skip it by posting straight to the API.
  activityNote: z
    .string()
    .trim()
    .min(
      ACTIVITY_NOTE_MIN,
      `Please tell us a bit more about what you're planning (at least ${ACTIVITY_NOTE_MIN} characters).`
    )
    .max(ACTIVITY_NOTE_MAX, `Please keep this under ${ACTIVITY_NOTE_MAX} characters.`),
  alcohol: z.boolean().default(false),
  addons: z
    .array(
      z.object({
        addOnId: z.string(),
        quantity: z.number().int().min(1).max(999),
      })
    )
    .default([]),
  // Card is the only method accepted for NEW bookings — Zelle required manual
  // payment-matching by the operator (missed holds overnight, confusing
  // concurrent holds) that card's webhook-driven confirm avoids entirely.
  // Enforced here, not just in the UI, so the public API can't be used to
  // create a new Zelle booking either. bookingDtoSchema above still accepts
  // "zelle" — historical bookings paid that way must keep displaying/working.
  paymentMethod: z.literal("card").default("card"),
  promoCode: z.string().trim().optional(),
});
export type CreateHoldInput = z.infer<typeof createHoldSchema>;

// ----- Peerspace email-reply agent -----
//
// Inbound Peerspace notification emails are forwarded into Resend Inbound,
// which POSTs the parsed message to /api/agent/inbound-email. Each Peerspace
// message thread has a unique Reply-To address; we use that address as the
// stable thread token to group an entire conversation. Claude drafts a reply
// (agent_drafts); an operator approves/edits/rejects it in the admin Inbox;
// on approve we email the reply back to the thread's Reply-To via Resend.

export const agentConversations = sqliteTable("agent_conversations", {
  id: text("id").primaryKey(),
  threadToken: text("thread_token").notNull().unique(), // normalized Peerspace Reply-To address
  peerspaceReplyTo: text("peerspace_reply_to"), // full Reply-To header value
  guestName: text("guest_name"),
  guestEmail: text("guest_email"), // may be masked by Peerspace / null
  bookingId: text("booking_id"), // matched booking, if any (refs bookings.id)
  subject: text("subject"),
  status: text("status").notNull().default("open"), // open | closed
  inquiryDetails: text("inquiry_details"), // JSON {listing,dateTime,attendees} parsed from the Peerspace email
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export type AgentConversationRow = typeof agentConversations.$inferSelect;

export const agentMessages = sqliteTable("agent_messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  direction: text("direction").notNull(), // inbound | outbound
  fromAddress: text("from_address"),
  toAddress: text("to_address"),
  subject: text("subject"),
  bodyText: text("body_text"),
  bodyHtml: text("body_html"),
  providerMessageId: text("provider_message_id"), // for inbound dedupe; Resend id for outbound
  rawJson: text("raw_json"), // original provider payload (inbound) for debugging
  createdAt: integer("created_at").notNull(),
});
export type AgentMessageRow = typeof agentMessages.$inferSelect;

export const agentDrafts = sqliteTable("agent_drafts", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  inboundMessageId: text("inbound_message_id").notNull(),
  proposedSubject: text("proposed_subject"),
  proposedBodyText: text("proposed_body_text"),
  proposedBodyHtml: text("proposed_body_html"),
  editedBody: text("edited_body"), // operator's edited plain-text override, if any
  model: text("model"),
  status: text("status").notNull().default("pending"), // pending | approved | rejected | sent | error
  needsHuman: integer("needs_human", { mode: "boolean" }).notNull().default(false), // bot wasn't confident; do not auto-send
  autoSent: integer("auto_sent", { mode: "boolean" }).notNull().default(false), // sent automatically (not operator-approved)
  reviewedBy: text("reviewed_by"),
  reviewedAt: integer("reviewed_at"),
  sentAt: integer("sent_at"),
  resendId: text("resend_id"),
  error: text("error"),
  createdAt: integer("created_at").notNull(),
});
export type AgentDraftRow = typeof agentDrafts.$inferSelect;

// DTOs returned by the admin Inbox API.
export const agentMessageDtoSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  direction: z.enum(["inbound", "outbound"]),
  fromAddress: z.string().nullable().optional(),
  toAddress: z.string().nullable().optional(),
  subject: z.string().nullable().optional(),
  bodyText: z.string().nullable().optional(),
  bodyHtml: z.string().nullable().optional(),
  createdAt: z.number(),
});
export type AgentMessageDto = z.infer<typeof agentMessageDtoSchema>;

export const agentDraftDtoSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  inboundMessageId: z.string(),
  proposedSubject: z.string().nullable().optional(),
  proposedBodyText: z.string().nullable().optional(),
  editedBody: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  status: z.enum(["pending", "approved", "rejected", "sent", "error"]),
  needsHuman: z.boolean().optional(),
  autoSent: z.boolean().optional(),
  reviewedAt: z.number().nullable().optional(),
  sentAt: z.number().nullable().optional(),
  resendId: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  createdAt: z.number(),
});
export type AgentDraftDto = z.infer<typeof agentDraftDtoSchema>;

export const agentConversationDtoSchema = z.object({
  id: z.string(),
  threadToken: z.string(),
  peerspaceReplyTo: z.string().nullable().optional(),
  guestName: z.string().nullable().optional(),
  guestEmail: z.string().nullable().optional(),
  bookingId: z.string().nullable().optional(),
  subject: z.string().nullable().optional(),
  status: z.enum(["open", "closed"]),
  inquiryDetails: z.string().nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  messages: z.array(agentMessageDtoSchema).default([]),
  drafts: z.array(agentDraftDtoSchema).default([]),
});
export type AgentConversationDto = z.infer<typeof agentConversationDtoSchema>;

// Operator action on a draft from the admin Inbox.
export const agentDraftActionSchema = z.object({
  action: z.enum(["approve", "reject", "edit"]),
  editedBody: z.string().trim().min(1).optional(),
  teach: z.boolean().optional(), // on approve, append the guest Q + reply to the knowledge base
});
export type AgentDraftAction = z.infer<typeof agentDraftActionSchema>;

// Upcoming Peerspace bookings captured from confirmation/update emails, used for
// the night-before add-on prep reminder. Keyed by the Peerspace booking id (or a
// guest+studio+date fallback); versioned by the source email's date so the latest
// update wins.
export const peerspaceBookings = sqliteTable("peerspace_bookings", {
  id: text("id").primaryKey(),
  bookingKey: text("booking_key").notNull().unique(),
  guestName: text("guest_name"),
  studio: text("studio"),
  dateTimeText: text("date_time_text"),
  startEpoch: integer("start_epoch"), // booking start (epoch ms) for scheduling
  addons: text("addons"), // JSON array of { name, qty }
  addonsTruncated: integer("addons_truncated", { mode: "boolean" })
    .notNull()
    .default(false),
  viewLink: text("view_link"),
  sourceEmailAt: integer("source_email_at").notNull().default(0), // version
  reminderSentAt: integer("reminder_sent_at"),
  status: text("status").notNull().default("active"), // active | cancelled
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});
export type PeerspaceBookingRow = typeof peerspaceBookings.$inferSelect;

// Generic key/value settings (e.g. the editable agent knowledge base). Lets the
// operator change runtime config without a redeploy; persists in the DB.
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value"),
  updatedAt: integer("updated_at").notNull(),
});
export type AppSettingRow = typeof appSettings.$inferSelect;

// Admin payload to update the knowledge base from the browser editor.
export const agentKnowledgeUpdateSchema = z.object({
  text: z.string().max(200000),
});
export type AgentKnowledgeUpdate = z.infer<typeof agentKnowledgeUpdateSchema>;

// Which activities a guest can pick at a given space. Lincoln Apartment is used
// for production shoots (and, eventually, monthly stays) — not corporate
// meetings or parties, so Meeting/Event are left off its list. Studios 1-3 keep
// all three. Shared by the client (filters the Activity picker) and the server
// (POST /api/bookings rejects a combination not listed here) so the two can
// never disagree about what's actually bookable where.
export const SPACE_ACTIVITY_IDS: Record<string, readonly string[]> = {
  "studio-1": ["production", "meeting", "event"],
  "studio-2": ["production", "meeting", "event"],
  "studio-3": ["production", "meeting", "event"],
  "lincoln-apartment": ["production"],
};

// Access/entry instruction templates sent on a confirmed booking. Kept in the DB
// only (never the repo) because they contain door/lockbox codes. Studio 1 & 2
// have a 9am–3pm ("day") and an after-hours variant; Studio 3 and Lincoln have a
// single set.
// One set of entry instructions per space, sent regardless of booking time —
// all guests come in the same way. (Studios 1 & 2 previously had a 9am–3pm vs
// after-hours split; that was collapsed into a single set each.)
export const BOOKING_INSTRUCTION_KEYS = [
  "studio-1",
  "studio-2",
  "studio-3",
  "lincoln-apartment",
] as const;
export type BookingInstructionKey = (typeof BOOKING_INSTRUCTION_KEYS)[number];

export const BOOKING_INSTRUCTION_LABELS: Record<BookingInstructionKey, string> = {
  "studio-1": "Studio 1 (any time)",
  "studio-2": "Studio 2 (any time)",
  "studio-3": "Studio 3 (any time)",
  "lincoln-apartment": "Lincoln Apartment (any time)",
};

export const agentInstructionsUpdateSchema = z.object({
  instructions: z.record(z.string().max(20000)),
});
export type AgentInstructionsUpdate = z.infer<typeof agentInstructionsUpdateSchema>;

// ----- Lincoln Apartment monthly-stay pricing -----
// Operator-configurable nightly rate + minimum nights, stored in app_settings
// (see server/stay-pricing.ts) the same way entry instructions are — editable
// from admin, no redeploy. This is pricing CONFIGURATION only; it doesn't yet
// gate or power a guest-facing "book a stay" flow (date-range picker,
// cancellation policy, any identity verification) — that's a separate,
// not-yet-built feature. Saving a rate here has no visible effect on the site
// until that flow exists.
export const stayPricingSchema = z.object({
  nightlyRate: z.number().min(1, "Nightly rate must be at least $1.").max(100000),
  // Matches "only allow 30 days minimum" — kept editable rather than a hardcoded
  // constant since a minimum-stay length is the kind of thing that changes
  // seasonally without wanting a code deploy for it.
  minNights: z.number().int().min(1).max(365).default(30),
});
export type StayPricing = z.infer<typeof stayPricingSchema>;
