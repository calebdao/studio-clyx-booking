import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "node:http";
import v8 from "node:v8";
import { storage } from "./storage";
import {
  createHoldSchema,
  createAddOnSchema,
  updateAddOnSchema,
  agentDraftActionSchema,
  agentKnowledgeUpdateSchema,
  agentInstructionsUpdateSchema,
  stayPricingSchema,
  SPACE_ACTIVITY_IDS,
  EVENT_CLEANING_FEE,
  ALCOHOL_FEE,
  guestSurchargeRate,
  applyPromo,
  isPromoSingleUse,
  type BookingDto,
  type SelectedAddOn,
} from "@shared/schema";
import { applyPromoWithRedemption, isPromoRedeemedAmong } from "./promo-redemption";
import {
  integrationsStatus,
  pushBookingToCalendar,
  pushHoldToCalendar,
  removeCalendarEvent,
  sendConfirmationEmail,
  sendEntryInstructionsEmail,
  SPACE_LABELS,
  computeBookingPricing,
  sendRequestApprovedEmail,
  sendRequestDeclinedEmail,
  sendOwnerStayRequestAlert,
  sendStayRequestReceivedEmail,
  sendStayRequestDeclinedEmail,
  sendStayConfirmedEmail,
  sendOwnerBookingAlert,
  startHoldExpirySweeper,
} from "./integrations";
import { gmailStatus } from "./gmail";
import {
  EVENT_SECURITY_NOTE,
  getInstructionTemplates,
  saveInstructionTemplates,
  selectInstruction,
  type StudioKey,
} from "./booking-instructions";
import { getStayPricing, saveStayPricing } from "./stay-pricing";
import { validateStayDates, computeStayBaseTotal } from "@shared/stay-booking";
import { planCalendarMerge, type SpaceEvents } from "./calendar-merge";
import { bookingBlocksAvailability } from "@shared/availability";
import type { CreateHoldInput } from "@shared/schema";
import { applyBookingBuffers, removeBookingBuffers } from "./booking-buffers";
import { startAddonReminderScheduler } from "./addon-reminders";
import {
  constructWebhookEvent,
  createDraftPaymentIntent,
  createPaymentIntentForBooking,
  decodeDraftMetadata,
  getStripePublishableKey,
  refundPaymentIntent,
  capturePaymentIntent,
  cancelPaymentIntent,
  createRequestPaymentIntent,
  stripeStatus,
} from "./stripe";
import { sendSlotTakenRefundEmail, sendOwnerCardBookingFailedAlert } from "./integrations";
import { getBookingAnalytics } from "./analytics";
import {
  agentAutoSendInstructions,
  agentEnabled,
  agentStatus,
  appendLearnedAnswer,
  deliverReply,
  generateDraftForConversation,
  getEffectiveKnowledge,
  getKnowledgeFileDefault,
  resetKnowledgeToFile,
  saveKnowledge,
} from "./agent";
import {
  gmailInboundStatus,
  startGmailInboundPoller,
} from "./gmail-inbound";
import {
  isCalendarLiveForSpace,
  calendarIdForSpace,
  listEventsForSpace,
  SPACE_CALENDAR_ENV,
} from "./google-calendar";
import { fromZodError } from "zod-validation-error";
import { ZodError } from "zod";

// Booking-domain rules (kept in sync with client/src/lib/booking-data.ts).
const SLOT_MINUTES = 30;
const MIN_LEAD_HOURS = 7;
const MIN_DURATION_HOURS = 2;
const BOOKING_WINDOW_MONTHS = 12;

function validateBookingRules(start: Date, end: Date) {
  // 30-minute increments
  if (start.getMinutes() % SLOT_MINUTES !== 0 || end.getMinutes() % SLOT_MINUTES !== 0) {
    throw httpError(400, "Bookings must align to 30-minute increments.");
  }
  // 2-hour minimum
  const ms = end.getTime() - start.getTime();
  if (ms < MIN_DURATION_HOURS * 60 * 60 * 1000) {
    throw httpError(400, "Minimum booking length is 2 hours.");
  }
  // 7-hour lead time
  const leadMs = MIN_LEAD_HOURS * 60 * 60 * 1000;
  if (start.getTime() - Date.now() < leadMs) {
    throw httpError(400, "Bookings need at least 7 hours of lead time.");
  }
  // 12-month window
  const windowMs = BOOKING_WINDOW_MONTHS * 31 * 24 * 60 * 60 * 1000;
  if (start.getTime() - Date.now() > windowMs) {
    throw httpError(400, "Bookings can only be made up to 12 months in advance.");
  }
}

function httpError(status: number, message: string) {
  const e = new Error(message) as Error & { status?: number };
  e.status = status;
  return e;
}

// Twilio Voice webhook for the 56 Bogart St buzzer. The intercom is reprogrammed
// to dial a Twilio number; Twilio fetches this and we return TwiML that plays the
// door-open DTMF tone. Env:
//   DOOR_AUTO_OPEN_ENABLED   "true" => auto-open on any buzz; else forward to cell
//   DOOR_OPEN_DTMF           digit(s) that open the door (default "9")
//   DOOR_OPEN_PAUSE_SECONDS  pause before the tone so the line is up (default 1)
//   DOOR_FORWARD_NUMBER      your cell (E.164, e.g. +16463842698) for the fallback
//   DOOR_INTERCOM_CALLER     if set, only auto-open for calls FROM this number
//                            (last-10-digit match) — lets you forward your cell's
//                            missed calls here without other callers opening the door
// Note: hitting this URL directly does nothing — the door only opens when Twilio
// plays the tone on the live call the intercom placed.
function last10(n: string): string {
  return (n || "").replace(/\D/g, "").slice(-10);
}
// DTMF tone pairs (low Hz, high Hz) per key.
const DTMF_FREQS: Record<string, [number, number]> = {
  "1": [697, 1209], "2": [697, 1336], "3": [697, 1477],
  "4": [770, 1209], "5": [770, 1336], "6": [770, 1477],
  "7": [852, 1209], "8": [852, 1336], "9": [852, 1477],
  "0": [941, 1336], "*": [941, 1209], "#": [941, 1477],
};

// G.711 μ-law encode a 16-bit linear sample to one byte. μ-law @ 8 kHz is the
// PSTN-native codec Twilio uses internally, so a μ-law WAV is the format Twilio
// reliably plays (a 16-bit PCM WAV was served fine but Twilio wouldn't play it).
function linearToMuLaw(sample: number): number {
  const BIAS = 132;
  const CLIP = 32635;
  let sign = 0;
  if (sample < 0) {
    sign = 0x80;
    sample = -sample;
  }
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (sample & mask) === 0 && exponent > 0; exponent--, mask >>= 1);
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

// Generate a mono 8 kHz μ-law WAV of a single DTMF digit held for `seconds`.
// `<Play digits>` only emits a ~0.5s beep and can't be truly sustained; an
// intercom latch that needs the tone HELD gets this continuous audio instead.
function buildDtmfWav(digit: string, seconds: number): Buffer {
  const sampleRate = 8000;
  const n = Math.floor(sampleRate * seconds);
  const [f1, f2] = DTMF_FREQS[digit] || DTMF_FREQS["9"];
  const data = Buffer.alloc(n);
  // 0.4 per component → 0.8 combined peak: loud without clipping.
  const amp = 0.4 * 32767;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const s = amp * (Math.sin(2 * Math.PI * f1 * t) + Math.sin(2 * Math.PI * f2 * t));
    data[i] = linearToMuLaw(Math.max(-32768, Math.min(32767, Math.round(s))));
  }
  // Non-PCM WAV (μ-law, format 7) must use an 18-byte fmt chunk (with cbSize)
  // AND a `fact` chunk giving the sample count. Strict decoders like Twilio
  // reject a μ-law file that reuses the 16-byte PCM-style header → silence.
  const header = Buffer.alloc(58);
  header.write("RIFF", 0);
  header.writeUInt32LE(50 + data.length, 4); // file size - 8
  header.write("WAVE", 8);
  // fmt chunk (18 bytes)
  header.write("fmt ", 12);
  header.writeUInt32LE(18, 16);
  header.writeUInt16LE(7, 20); // 7 = μ-law
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28); // byte rate (1 byte/sample)
  header.writeUInt16LE(1, 32); // block align
  header.writeUInt16LE(8, 34); // bits per sample
  header.writeUInt16LE(0, 36); // cbSize
  // fact chunk (required for non-PCM)
  header.write("fact", 38);
  header.writeUInt32LE(4, 42);
  header.writeUInt32LE(n, 46); // number of samples
  // data chunk
  header.write("data", 50);
  header.writeUInt32LE(data.length, 54);
  return Buffer.concat([header, data]);
}

function doorOpenDigit(): string {
  return ((process.env.DOOR_OPEN_DTMF ?? "9").replace(/[^0-9*#]/g, "")[0]) || "9";
}
// Absolute base URL Twilio should fetch the tone audio from. Prefer an explicit
// env, else derive from the incoming request's host (works on Render).
function doorBaseUrl(req: { get(name: string): string | undefined }): string {
  const explicit = (process.env.PUBLIC_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (explicit) return explicit;
  const proto = (req.get("x-forwarded-proto") || "https").split(",")[0].trim();
  const host = req.get("x-forwarded-host") || req.get("host") || "studio-clyx-booking.onrender.com";
  return `${proto}://${host}`;
}
function doorToneSeconds(): number {
  return Math.max(0.5, Math.min(10, Number(process.env.DOOR_TONE_SECONDS ?? 3) || 3));
}

// The TwiML body that actually opens the door: pause so the line is up, then the
// open tone, then hang up. Default = Twilio NATIVE DTMF (`<Play digits>`), which
// injects a real DTMF signal the intercom detects reliably. Set DOOR_OPEN_DTMF to
// a repeated string (e.g. "999") for a longer tone. The served-WAV "held tone"
// (DOOR_TONE_HOLD=true) is opt-in/experimental — some carriers/Twilio don't play
// it, so it's off by default.
function openToneTwiml(baseUrl?: string): string {
  const pause = Math.max(
    0,
    Math.min(10, Number(process.env.DOOR_OPEN_PAUSE_SECONDS ?? 1) || 1)
  );
  const hold = (process.env.DOOR_TONE_HOLD ?? "false").toLowerCase() === "true";
  const repeat = Math.max(1, Math.min(5, Number(process.env.DOOR_TONE_REPEAT ?? 1) || 1));
  let body: string;
  if (hold && baseUrl) {
    // Version the URL (digit + length + codec rev) so Twilio's media cache never
    // serves a stale copy from before a tone change.
    const ver = `${doorOpenDigit()}-${doorToneSeconds()}-ulaw`;
    const url = `${baseUrl}/api/voice/tone.wav?v=${ver}`;
    body = `<Play>${url}</Play>`.repeat(repeat);
  } else {
    const dtmf = ((process.env.DOOR_OPEN_DTMF ?? "9").replace(/[^0-9wW#*]/g, "")) || "9";
    body = `<Play digits="${dtmf}"/>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="${pause}"/>${body}<Hangup/></Response>`;
}
function doorEntryTwiml(from: string, baseUrl?: string): string {
  const enabled =
    (process.env.DOOR_AUTO_OPEN_ENABLED ?? "").toLowerCase() === "true";
  const allowed = (process.env.DOOR_INTERCOM_CALLER ?? "").trim();
  const callerOk = !allowed || (last10(from) !== "" && last10(from) === last10(allowed));

  if (!enabled || !callerOk) {
    // Not a call we should auto-open. When auto-open is simply off, forward to
    // the cell so you can answer manually; otherwise (a non-intercom caller that
    // got here via forwarding) just hang up.
    const fwd = (process.env.DOOR_FORWARD_NUMBER ?? "").trim();
    const action = !enabled && fwd ? `<Dial>${fwd}</Dial>` : `<Hangup/>`;
    return `<?xml version="1.0" encoding="UTF-8"?><Response>${action}</Response>`;
  }

  // Ring-first mode: ring your cell first; if you answer you press 9 yourself, if
  // you don't pick up Twilio auto-opens (handled by /api/voice/door/after).
  const ringFirst = (process.env.DOOR_RING_FIRST ?? "").toLowerCase() === "true";
  const cell = (process.env.DOOR_FORWARD_NUMBER ?? "").trim();
  if (ringFirst && cell) {
    const timeout = Math.max(5, Math.min(60, Number(process.env.DOOR_RING_TIMEOUT ?? 18) || 18));
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial timeout="${timeout}" answerOnBridge="true" action="/api/voice/door/after" method="POST"><Number>${cell}</Number></Dial></Response>`;
  }

  // Immediate auto-open.
  return openToneTwiml(baseUrl);
}

// Local activity rate table — kept in sync with server/integrations.ts and
// client/src/lib/booking-data.ts. Used to compute the base total for the
// no-hold card flow before the booking row exists.
const ACTIVITY_RATE_USD: Record<string, number> = {
  production: 60,
  meeting: 80,
  event: 80,
};

async function previewBookingConflict(
  spaceId: BookingDto["spaceId"],
  startIso: string,
  endIso: string,
  /** When given, this guest's own unpaid holds don't count as conflicts. */
  guestEmail?: string
): Promise<string | null> {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  const all = await storage.listBookings();

  const overlapping = all.filter((b) => {
    if (b.spaceId !== spaceId) return false;
    if (!bookingBlocksAvailability(b)) return false;
    const bs = new Date(b.start).getTime();
    const be = new Date(b.end).getTime();
    return bs < end && be > start;
  });

  // A guest who placed a Zelle hold and then switched to card must not be
  // blocked by their OWN unpaid hold. Without this they were told "this slot is
  // no longer available" about a slot they themselves were holding — which
  // reads as someone else having just taken it, and pushes them off the card
  // path entirely.
  const ownHolds = guestEmail
    ? overlapping.filter(
        (b) =>
          (b.status === "held" || b.status === "pending") &&
          b.guest.email.trim().toLowerCase() === guestEmail.trim().toLowerCase()
      )
    : [];
  const ownHoldIds = new Set(ownHolds.map((b) => b.id));
  if (overlapping.some((b) => !ownHoldIds.has(b.id))) {
    return "This slot is no longer available.";
  }

  // Google Calendar live check (will already be merged via listBookings, but
  // double-check defensively in case of cache). The guest's own hold has a
  // tentative [HOLD] event on that calendar, so exclude those event ids too —
  // otherwise this check re-blocks exactly what we just forgave above.
  if (isCalendarLiveForSpace(spaceId)) {
    const ownHoldEventIds = new Set(
      ownHolds
        .map((b) => b.googleEventId)
        .filter((x): x is string => Boolean(x))
    );
    const gc = await listEventsForSpace(
      spaceId,
      new Date(start),
      new Date(end)
    );
    if (gc.ok) {
      const ev = gc.events.find((e) => {
        if (ownHoldEventIds.has(e.id)) return false;
        const bs = new Date(e.start).getTime();
        const be = new Date(e.end).getTime();
        return bs < end && be > start;
      });
      if (ev) {
        return "This slot is no longer available (blocked by an external calendar event).";
      }
    }
  }
  return null;
}

async function resolveAddonsForBooking(
  inputAddons: Array<{ addOnId: string; quantity: number }>
): Promise<SelectedAddOn[]> {
  if (!inputAddons || inputAddons.length === 0) return [];
  const catalog = await storage.listAddOns(false); // active only
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const out: SelectedAddOn[] = [];
  for (const a of inputAddons) {
    const item = byId.get(a.addOnId);
    if (!item) continue;
    const lineTotal =
      item.priceType === "flat"
        ? Math.round(item.price * 100) / 100
        : Math.round(item.price * a.quantity * 100) / 100;
    out.push({
      addOnId: item.id,
      name: item.name,
      price: item.price,
      priceType: item.priceType,
      quantity: a.quantity,
      lineTotal,
    });
  }
  return out;
}

// Async because the single-use redemption check needs the current bookings
// list. Every call site is already inside an async handler.
async function computePreviewBaseTotal(args: {
  activityId: string;
  start: string;
  end: string;
  guestCount: number;
  alcohol: boolean;
  addons: SelectedAddOn[];
  promoCode?: string | null;
  // Per-customer single-use scopes redemption to this email.
  guestEmail: string;
}): Promise<number> {
  const baseRate = ACTIVITY_RATE_USD[args.activityId] ?? 0;
  const hours = Math.max(
    0,
    (new Date(args.end).getTime() - new Date(args.start).getTime()) / 36e5
  );
  const surchargeRate = guestSurchargeRate(args.guestCount);
  const base = Math.round(baseRate * hours * 100) / 100;
  const guestSurcharge = surchargeRate * hours;
  const cleaningFee = args.activityId === "event" ? EVENT_CLEANING_FEE : 0;
  const alcoholFee = args.alcohol ? ALCOHOL_FEE : 0;
  const addonsTotal = args.addons.reduce(
    (s, a) => s + (a.lineTotal ?? 0),
    0
  );
  // Promo discounts the hourly room rate (base) only. This is the point the
  // real charge amount is locked in (Stripe charges exactly this number), so
  // single-use enforcement has to gate HERE, not just at webhook-confirmation
  // time — by then the money has already moved.
  const promoDiscount = applyPromoWithRedemption({
    base,
    hours,
    activityId: args.activityId,
    rawCode: args.promoCode ?? null,
    startIso: args.start,
    guestEmail: args.guestEmail,
    bookings: await storage.listBookings(),
  }).discount;
  return (
    Math.round(
      (base + guestSurcharge + cleaningFee + alcoholFee + addonsTotal - promoDiscount) * 100
    ) / 100
  );
}

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Kick off the hold expiry sweeper so server-side state matches reality.
  // Also dispatches owner reminders for bookings unpaid after 1 hour.
  startHoldExpirySweeper({
    expireHolds: (now) => storage.expireHolds(now),
    listOverdueReminderTargets: (now) =>
      storage.listOverdueReminderTargets(now),
    markReminderSent: (id, now) => storage.markReminderSent(id, now),
    onHoldExpired: async (b) => {
      // When a hold expires, remove the tentative Google Calendar event so the
      // slot frees up for other channels (Peerspace/Giggster). The booking
      // remains in the system as a pending request.
      if (b.googleEventId && b.googleCalendarId) {
        try {
          await removeCalendarEvent(b);
          await storage.setGoogleEvent(b.id, null, null);
        } catch (e) {
          console.error("hold-expired calendar cleanup error", e);
        }
      }
    },
  });

  // Start the Peerspace email-reply agent's Gmail IMAP poller (reads inbound
  // Peerspace messages from the linked Gmail). No-op unless AGENT_ENABLED and
  // GMAIL_USER/GMAIL_APP_PASSWORD are set.
  startGmailInboundPoller();

  // Night-before equipment add-on prep reminders for Peerspace bookings.
  startAddonReminderScheduler();

  // ----- Bookings -----
  // Public availability feed. This endpoint is unauthenticated and served to
  // every visitor's browser, so it must carry NO personal data — only what the
  // scheduler needs to render a slot as free/taken. Guest name/email/phone,
  // pricing, add-ons, payment + promo details are stripped. Operators get the
  // full records from the PIN-protected /api/admin/bookings below.
  function toPublicAvailability(b: BookingDto) {
    return {
      id: b.id,
      spaceId: b.spaceId,
      activityId: b.activityId,
      start: b.start,
      end: b.end,
      status: b.status,
      holdExpiresAt: b.holdExpiresAt,
      holdActive: b.holdActive,
      source: b.source,
      // Neutral placeholders so the shape stays a valid Booking client-side
      // without leaking anyone's identity.
      guest: { firstName: "", lastName: "", email: "" },
      guestCount: 1,
      alcohol: false,
      addons: [],
      paymentMethod: "zelle" as const,
      cardFeeAmount: 0,
      createdAt: b.createdAt,
    };
  }

  // /api/bookings is polled every ~30s by every visitor, and the Google Calendar
  // merge (12 months × 4 calendars, paginated) is heavy. Fetching it on every
  // request pins CPU/memory and can crash the instance. Cache the merged result
  // briefly; a single in-flight fetch is shared, and booking mutations invalidate
  // it so changes still show promptly.
  let mergedCache: { at: number; data: BookingDto[] } | null = null;
  let mergedInflight: Promise<BookingDto[]> | null = null;
  const MERGED_TTL_MS = 45_000;

  function invalidateMergedBookings() {
    mergedCache = null;
  }

  async function listMergedBookings(): Promise<BookingDto[]> {
    const now = Date.now();
    if (mergedCache && now - mergedCache.at < MERGED_TTL_MS) return mergedCache.data;
    if (mergedInflight) return mergedInflight;
    mergedInflight = (async () => {
      // opportunistic sweep so listings reflect current reality
      await storage.expireHolds(Date.now());
      const bookings = await storage.listBookings();
      const merged = await mergeGoogleCalendarBusy(bookings);
      mergedCache = { at: Date.now(), data: merged };
      return merged;
    })();
    try {
      return await mergedInflight;
    } finally {
      mergedInflight = null;
    }
  }

  app.get("/api/bookings", async (_req, res, next) => {
    try {
      const merged = await listMergedBookings();
      // Ship only what actually blocks a slot. Rejected bookings and lapsed
      // holds stay in the database (the operator still needs to see them) but
      // must never reach the guest scheduler, which draws everything it is given.
      res.json(
        merged.filter(bookingBlocksAvailability).map(toPublicAvailability)
      );
    } catch (e) {
      next(e);
    }
  });

  // Public, unauthenticated: whether a per-customer single-use promo code has
  // already been used by the given email. Takes the caller's own email as a
  // query param — the response reveals nothing about anyone else, since it
  // only ever confirms "has THIS email (the one you supplied) used this code,"
  // never who else has. Lets the booking page tell a guest "you've already
  // used this code" live, while they're still typing, rather than only
  // discovering it after submitting: the final price computation
  // (computePreviewBaseTotal / computeServerBaseTotal) silently drops the
  // discount either way, same as any other promo that doesn't qualify, so
  // without this check the guest's only sign something changed would be a
  // lower-than-expected total on their receipt.
  app.get("/api/promos/:code/redeemed", async (req, res, next) => {
    try {
      const code = String(req.params.code || "");
      const email = String(req.query.email || "");
      if (!isPromoSingleUse(code)) {
        return res.json({ singleUse: false, redeemed: false });
      }
      if (!email.trim()) {
        // No email to check against yet — can't determine redemption, and
        // nothing is scoped to "nobody" so the honest answer is "not known".
        return res.json({ singleUse: true, redeemed: false });
      }
      const bookings = await storage.listBookings();
      res.json({
        singleUse: true,
        redeemed: isPromoRedeemedAmong(bookings, code, email),
      });
    } catch (e) {
      next(e);
    }
  });

  // Operator-only: full booking records (guest contact details, pricing, etc.).
  // PIN-gated so guest PII is never exposed on the public feed above.
  app.get("/api/admin/bookings", requireAdmin, async (_req, res, next) => {
    try {
      const merged = await listMergedBookings();
      res.json(merged);
    } catch (e) {
      next(e);
    }
  });

  // Operator-only: historical booking analytics (day-of-week / month / studio)
  // over a configurable lookback. Queries Google Calendar history + DB directly
  // rather than the 24h-back availability feed, so it reflects real past demand.
  app.get("/api/admin/analytics", requireAdmin, requireInsightsPin, async (req, res, next) => {
    try {
      const months = Number(req.query.months);
      res.json(await getBookingAnalytics(Number.isFinite(months) ? months : 12));
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/bookings", async (req, res, next) => {
    try {
      const input = createHoldSchema.parse(req.body);
      const start = new Date(input.start);
      const end = new Date(input.end);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        throw httpError(400, "Invalid start/end timestamps.");
      }

      // A monthly stay has nothing in common with the hourly booking rules
      // below (30-min alignment, 2-hour minimum, SPACE_ACTIVITY_IDS) — it's a
      // day-granularity check-in/check-out window with its own validation and
      // its own approval step. Branch out before any hourly-specific check
      // runs, rather than trying to make one validator cover both shapes.
      if (input.activityId === "stay") {
        await storage.expireHolds(Date.now());
        return await handleStayBookingRequest(input, res);
      }

      validateBookingRules(start, end);
      // Defensive — the booking form already only offers the activities
      // listed for the chosen space (SPACE_ACTIVITY_IDS), but that's a UI
      // filter, not a trust boundary: a direct POST could still set
      // spaceId:"lincoln-apartment", activityId:"event". Reject it here too.
      if (!SPACE_ACTIVITY_IDS[input.spaceId]?.includes(input.activityId)) {
        throw httpError(
          400,
          `"${input.activityId}" isn't offered at this space.`
        );
      }
      await storage.expireHolds(Date.now());

      // Every booking instant-books by card, any hour — there is no more
      // out-of-hours approval gate (removed; guests no longer wait on an
      // operator decision regardless of what time they book) and no more
      // Zelle hold-and-wait branch (createHoldSchema rejects any
      // paymentMethod other than "card" before this handler ever runs).
      //
      // Do NOT create a booking row or a Google hold. Just create a Stripe
      // PaymentIntent with all the booking details in metadata. The booking is
      // materialized in the DB only when the webhook reports
      // `payment_intent.succeeded`. This eliminates the "I clicked Book now
      // then changed my mind and now my own slot is locked" UX problem.

      // Still run a conflict check so we don't take a customer's money for an
      // obviously-unavailable slot. Races between this check and the webhook
      // are caught by `createConfirmedBookingFromDraft` (it re-runs the
      // conflict check and auto-refunds if needed).
      const conflictPreview = await previewBookingConflict(
        input.spaceId,
        input.start,
        input.end,
        input.guest.email
      );
      if (conflictPreview) {
        throw httpError(409, conflictPreview);
      }

      // Resolve addons & compute the base total server-side so the customer
      // sees authoritative numbers in the Stripe Element.
      const resolvedAddons = await resolveAddonsForBooking(input.addons);
      const baseTotal = await computePreviewBaseTotal({
        activityId: input.activityId,
        start: input.start,
        end: input.end,
        guestCount: input.guestCount,
        alcohol: input.alcohol,
        addons: resolvedAddons,
        promoCode: input.promoCode ?? null,
        guestEmail: input.guest.email,
      });
      const piResult = await createDraftPaymentIntent({
        spaceId: input.spaceId,
        activityId: input.activityId,
        start: input.start,
        end: input.end,
        guest: {
          firstName: input.guest.firstName,
          lastName: input.guest.lastName,
          email: input.guest.email,
          phone: input.guest.phone,
        },
        guestCount: input.guestCount,
        activityNote: input.activityNote,
        alcohol: input.alcohol,
        addons: resolvedAddons,
        baseTotal,
        promoCode: input.promoCode ?? null,
      });
      if (!piResult.ok) {
        return res.status(502).json({
          ok: false,
          error: piResult.error ?? "Stripe error",
        });
      }
      // Synthetic booking-shaped object for client display only — NOT in DB.
      const preview = {
        id: piResult.paymentIntentId ?? `pi_pending_${Date.now()}`,
        spaceId: input.spaceId,
        activityId: input.activityId,
        start: input.start,
        end: input.end,
        status: "pending" as const,
        guest: {
          firstName: input.guest.firstName,
          lastName: input.guest.lastName,
          email: input.guest.email,
          phone: input.guest.phone,
        },
        guestCount: input.guestCount,
        activityNote: input.activityNote,
        alcohol: input.alcohol,
        addons: resolvedAddons,
        // No holdExpiresAt / holdActive — the dialog hides the timer entirely
        // for card customers so they don't see a misleading countdown.
        paymentMethod: "card" as const,
        promoCode: input.promoCode || undefined,
        cardFeeAmount: piResult.cardFeeAmount,
        createdAt: Date.now(),
        source: "internal" as const,
      };
      return res.status(201).json({
        ...preview,
        _stripe: {
          clientSecret: piResult.clientSecret,
          publishableKey: piResult.publishableKey,
          paymentIntentId: piResult.paymentIntentId,
          mode: piResult.mode,
          baseTotal: piResult.baseTotal,
          cardFeeAmount: piResult.cardFeeAmount,
          customerTotal: piResult.customerTotal,
        },
      });
    } catch (e) {
      if (e instanceof ZodError) {
        return next(httpError(400, fromZodError(e).toString()));
      }
      next(e);
    }
  });

  function requireAdmin(req: Request, _res: Response, next: NextFunction) {
    const expected = process.env.ADMIN_PIN ?? "0000";
    const provided = (req.headers["x-admin-pin"] as string | undefined) ?? "";
    if (provided !== expected) {
      return next(httpError(401, "Invalid admin PIN."));
    }
    next();
  }

  // Extra gate on top of requireAdmin for owner-only analytics (the Insights
  // tab). Staff have the admin PIN and full tab access, but Insights needs this
  // second PIN, set as INSIGHTS_PIN in the environment (never hardcoded — the
  // repo is public). Fail closed: if INSIGHTS_PIN is unset, Insights is locked
  // for everyone until it's configured.
  function requireInsightsPin(req: Request, _res: Response, next: NextFunction) {
    const expected = process.env.INSIGHTS_PIN ?? "";
    if (!expected) {
      return next(
        httpError(403, "Insights are locked. Set INSIGHTS_PIN in the server environment to enable access.")
      );
    }
    const provided = (req.headers["x-insights-pin"] as string | undefined) ?? "";
    if (provided !== expected) {
      return next(httpError(401, "Invalid insights PIN."));
    }
    next();
  }

  app.post("/api/admin/verify", (req, res) => {
    const expected = process.env.ADMIN_PIN ?? "0000";
    const provided = (req.body?.pin ?? "").toString();
    if (provided === expected) {
      return res.json({ ok: true });
    }
    res.status(401).json({ ok: false, message: "Invalid PIN." });
  });

  // Shared confirm chain so both the admin button and Stripe webhook run
  // identical post-confirm logic (status flip → calendar patch → guest email).
  // Booking start time as minutes-since-midnight in NY local time (for choosing
  // the day vs after-hours instruction template).
  function nyStartMinutes(iso: string): number | null {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return null;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(d);
    const h = Number(parts.find((p) => p.type === "hour")?.value);
    const m = Number(parts.find((p) => p.type === "minute")?.value);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  // Auto-send entry instructions for a confirmed DIRECT (studioclyx.com) booking,
  // mirroring the Peerspace flow: same DB templates, same event/after-hours
  // building-security note, same AGENT_AUTO_SEND_INSTRUCTIONS toggle. Best-effort:
  // never throws into the confirm chain.
  async function sendDirectBookingInstructions(booking: BookingDto): Promise<void> {
    if (!agentAutoSendInstructions()) return;
    const studio = booking.spaceId as StudioKey;
    const startMinutes = nyStartMinutes(booking.start);
    const tpl = selectInstruction(studio, startMinutes);
    if (!tpl.text) {
      console.warn(
        `[direct-booking] no entry instructions for ${studio} (${booking.id}): ${tpl.reason}`
      );
      return;
    }
    // Event/large-group bookings still get the building-security note; booking
    // TIME no longer affects it (instructions are the same regardless of hour).
    const isEvent =
      booking.activityId === "event" || booking.guestCount >= 20;
    const finalText =
      isEvent && studio !== "lincoln-apartment"
        ? tpl.text + EVENT_SECURITY_NOTE
        : tpl.text;
    try {
      const r = await sendEntryInstructionsEmail({
        to: booking.guest.email,
        bookingId: booking.id,
        text: finalText,
        // Gives the owners' copy a scannable subject line.
        summary: `${SPACE_LABELS[booking.spaceId] ?? booking.spaceId} · ${new Date(
          booking.start
        ).toLocaleString("en-US", {
          timeZone: "America/New_York",
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })}`,
      });
      console.log(
        r.ok
          ? `[direct-booking] sent ${studio} entry instructions for ${booking.id}${r.mode === "simulation" ? " (simulation)" : ""}`
          : `[direct-booking] entry-instructions send failed for ${booking.id}: ${"error" in r ? r.error : "unknown"}`
      );
    } catch (e) {
      console.error(`[direct-booking] entry-instructions error for ${booking.id}:`, e);
    }
  }

  // A guest who starts a Zelle hold, changes their mind and pays by card ends up
  // owning two records for overlapping time: the unpaid hold and the paid
  // booking. The hold can't be honoured — they can't occupy the room twice — and
  // leaving it alive keeps the slot blocked and leaves a tentative [HOLD] event
  // on the calendar. Retire it once the card payment lands.
  //
  // Only OVERLAPPING holds are retired. A hold at an unrelated time might be a
  // genuine second booking in progress, so it's left to run its course.
  async function releaseSupersededOwnHolds(booking: BookingDto): Promise<void> {
    const email = booking.guest.email.trim().toLowerCase();
    if (!email) return;
    const start = new Date(booking.start).getTime();
    const end = new Date(booking.end).getTime();
    let released = 0;
    try {
      const all = await storage.listBookings();
      for (const b of all) {
        if (b.id === booking.id) continue;
        if (b.spaceId !== booking.spaceId) continue;
        if (b.status !== "held" && b.status !== "pending") continue;
        if (b.holdActive === false) continue;
        if (b.guest.email.trim().toLowerCase() !== email) continue;
        const bs = new Date(b.start).getTime();
        const be = new Date(b.end).getTime();
        if (!(bs < end && be > start)) continue;
        if (b.googleEventId && b.googleCalendarId) {
          try {
            await removeCalendarEvent(b);
          } catch (e) {
            console.error(
              `[card] could not remove hold calendar event for ${b.id}:`,
              e
            );
          }
        }
        await storage.rejectBooking(b.id);
        released++;
        console.log(
          `[card] retired superseded own hold ${b.id} (${b.start}–${b.end}) after ${booking.id} was paid by card`
        );
      }
    } catch (e) {
      console.error(
        `[card] releasing superseded holds failed for ${booking.id}:`,
        e
      );
    }
    if (released > 0) invalidateMergedBookings();
  }

  // A monthly-stay booking request for Lincoln Apartment. Creates the booking
  // row immediately (pending, requiresApproval, 24h hold — see
  // STAY_HOLD_DURATION_MINUTES) and authorises the card WITHOUT charging it.
  // Nothing is captured until the operator approves in admin; declining
  // releases the authorisation. Reuses the exact approve/decline/capture
  // machinery built for the (now-removed) out-of-hours request feature —
  // see /api/bookings/:id/approve and /decline below.
  async function handleStayBookingRequest(
    input: CreateHoldInput,
    res: Response
  ): Promise<Response> {
    if (input.spaceId !== "lincoln-apartment") {
      throw httpError(400, "Monthly stays are only offered at Lincoln Apartment.");
    }
    if (!input.checkInDate || !input.checkOutDate) {
      throw httpError(400, "Check-in and check-out dates are required.");
    }
    const pricing = getStayPricing();
    const dates = validateStayDates({
      checkInDate: input.checkInDate,
      checkOutDate: input.checkOutDate,
      minNights: pricing.minNights,
    });
    if (!dates.ok) {
      throw httpError(400, dates.reason);
    }

    const conflict = await previewBookingConflict(
      input.spaceId,
      dates.start,
      dates.end,
      input.guest.email
    );
    if (conflict) throw httpError(409, conflict);

    // Override whatever start/end the client submitted with the server-derived
    // window — the client's copy is only ever used for its own live preview.
    const booking = await storage.createHold({
      ...input,
      start: dates.start,
      end: dates.end,
    });
    invalidateMergedBookings();

    const baseTotal = computeStayBaseTotal({
      nightlyRate: pricing.nightlyRate,
      nights: dates.nights,
    });
    const pi = await createRequestPaymentIntent({
      bookingId: booking.id,
      spaceId: input.spaceId,
      activityId: "stay",
      guestEmail: input.guest.email,
      baseTotal,
    });
    if (!pi.ok) {
      // Don't leave a request the guest can't pay for: drop it so the slot
      // frees up immediately and they can try again.
      await storage.rejectBooking(booking.id);
      invalidateMergedBookings();
      return res
        .status(502)
        .json({ ok: false, error: pi.error ?? "Stripe error" });
    }
    if (pi.paymentIntentId) {
      await storage.setStripePaymentIntent(booking.id, pi.paymentIntentId);
    }
    const stripeInfo = {
      clientSecret: pi.clientSecret,
      publishableKey: pi.publishableKey,
      paymentIntentId: pi.paymentIntentId,
      mode: pi.mode,
      baseTotal: pi.baseTotal,
      cardFeeAmount: pi.cardFeeAmount,
      customerTotal: pi.customerTotal,
    };

    try {
      const cal = await pushHoldToCalendar(booking);
      if (cal.ok && cal.mode === "live" && "eventId" in cal && "calendarId" in cal) {
        await storage.setGoogleEvent(
          booking.id,
          cal.eventId as string,
          cal.calendarId as string
        );
      }
    } catch (e) {
      console.error(`[stay] calendar hold failed for ${booking.id}:`, e);
    }

    try {
      await sendOwnerStayRequestAlert(booking);
    } catch (e) {
      console.error(`[stay] owner alert failed for ${booking.id}:`, e);
    }
    try {
      await sendStayRequestReceivedEmail(booking);
    } catch (e) {
      console.error(`[stay] guest ack failed for ${booking.id}:`, e);
    }

    const fresh = (await storage.getBooking(booking.id)) ?? booking;
    return res.status(201).json({ ...fresh, _stripe: stripeInfo });
  }

  async function runConfirmChain(bookingId: string) {
    const booking = await storage.confirmBooking(bookingId);
    if (!booking) throw httpError(404, "Booking not found.");
    invalidateMergedBookings();
    let calendar: Awaited<ReturnType<typeof pushBookingToCalendar>>;
    try {
      calendar = await pushBookingToCalendar(booking);
      if (
        calendar.ok &&
        calendar.mode === "live" &&
        "eventId" in calendar &&
        calendar.eventId
      ) {
        const calendarId = booking.googleCalendarId ?? null;
        await storage.setGoogleEvent(
          booking.id,
          calendar.eventId as string,
          calendarId
        );
      }
    } catch (e) {
      console.error("calendar push error", e);
      calendar = {
        ok: false,
        mode: "live" as const,
        error: e instanceof Error ? e.message : String(e),
      };
    }
    const isStay = booking.activityId === "stay";
    let email: Awaited<ReturnType<typeof sendConfirmationEmail>>;
    try {
      // sendConfirmationEmail assumes hourly pricing (activity rate x hours)
      // and would show nonsense on a stay — $0/hr x hundreds of hours, since
      // the hourly ACTIVITY_LABELS rate for "stay" is 0 (see that map's
      // comment). sendStayConfirmedEmail reads stayNightlyRate instead.
      email = isStay
        ? await sendStayConfirmedEmail(booking)
        : await sendConfirmationEmail(booking);
    } catch (e) {
      console.error("resend send error", e);
      email = {
        ok: false,
        mode: "live" as const,
        error: e instanceof Error ? e.message : String(e),
      };
    }
    // Place 30-min buffers before/after this confirmed booking on the
    // calendar — meaningless at stay scale, so skip it for one.
    if (!isStay) {
      try {
        await applyBookingBuffers(
          booking.spaceId,
          new Date(booking.start).getTime(),
          new Date(booking.end).getTime()
        );
      } catch (e) {
        console.error("booking buffer placement error", e);
      }
    }
    // Auto-send entry instructions alongside the confirmation email.
    await sendDirectBookingInstructions(booking);
    return { booking, calendar, email };
  }

  app.post("/api/bookings/:id/confirm", requireAdmin, async (req, res, next) => {
    try {
      const { booking, calendar, email } = await runConfirmChain(
        String(req.params.id)
      );
      res.json({ ...booking, email, calendar });
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/bookings/:id/reject", requireAdmin, async (req, res, next) => {
    try {
      const existing = await storage.getBooking(String(req.params.id));
      if (!existing) throw httpError(404, "Booking not found.");
      const booking = await storage.rejectBooking(String(req.params.id));
      invalidateMergedBookings();
      if (booking?.googleEventId && booking?.googleCalendarId) {
        try {
          await removeCalendarEvent(booking);
          await storage.setGoogleEvent(booking.id, null, null);
        } catch (e) {
          console.error("reject calendar cleanup error", e);
        }
      }
      if (booking) {
        try {
          await removeBookingBuffers(
            booking.spaceId,
            new Date(booking.start).getTime(),
            new Date(booking.end).getTime()
          );
        } catch (e) {
          console.error("reject buffer cleanup error", e);
        }
      }
      res.json({ ok: true, booking });
    } catch (e) {
      next(e);
    }
  });

  // ----- Out-of-hours request decisions -----

  // Accept a request. Card: capture the authorisation — the resulting
  // payment_intent.succeeded webhook confirms the booking through the normal
  // chain (calendar, confirmation email, entry instructions, buffers). Zelle:
  // mark it approved and NOW send the payment instructions we withheld.
  app.post("/api/bookings/:id/approve", requireAdmin, async (req, res, next) => {
    try {
      const booking = await storage.getBooking(String(req.params.id));
      if (!booking) throw httpError(404, "Booking not found.");
      if (!booking.requiresApproval) {
        throw httpError(400, "This booking doesn't need approval.");
      }
      if (booking.status === "confirmed") {
        return res.json({ ok: true, booking, note: "Already confirmed." });
      }
      if (booking.status === "rejected") {
        throw httpError(400, "This request was already declined.");
      }

      if (booking.paymentMethod === "card") {
        if (!booking.stripePaymentIntentId) {
          throw httpError(
            409,
            "No card authorisation on this request — ask the guest to re-enter their card."
          );
        }
        const cap = await capturePaymentIntent(booking.stripePaymentIntentId);
        if (!cap.ok) {
          // Most likely the guest never finished entering their card (the
          // PaymentIntent never reached requires_capture), or the ~7-day
          // authorisation window lapsed. Don't mark this approved — leave it
          // exactly as "needs your approval" so the vetting checklist stays
          // visible and it's obvious a retry is still needed, rather than
          // silently recording an approval that didn't actually happen.
          throw httpError(
            502,
            `Could not capture the card: ${cap.error ?? "unknown error"}. The guest may not have finished entering their card, or the authorisation may have expired — ask them to try again.`
          );
        }
        const approved = await storage.markRequestApproved(booking.id, Date.now());
        invalidateMergedBookings();
        // The webhook finishes the job (confirm + emails + buffers).
        return res.json({
          ok: true,
          booking: approved ?? booking,
          captured: true,
        });
      }

      const approved = await storage.markRequestApproved(booking.id, Date.now());
      invalidateMergedBookings();
      try {
        await sendRequestApprovedEmail(approved ?? booking);
      } catch (e) {
        console.error(`[request] approval email failed for ${booking.id}:`, e);
      }
      res.json({ ok: true, booking: approved ?? booking });
    } catch (e) {
      next(e);
    }
  });

  // Decline a request: release the card authorisation (no charge, no refund),
  // drop the calendar hold, free the slot, and tell the guest.
  app.post("/api/bookings/:id/decline", requireAdmin, async (req, res, next) => {
    try {
      const booking = await storage.getBooking(String(req.params.id));
      if (!booking) throw httpError(404, "Booking not found.");
      if (booking.status === "confirmed") {
        throw httpError(
          400,
          "This booking is already confirmed — cancel it instead of declining."
        );
      }
      if (booking.paymentMethod === "card" && booking.stripePaymentIntentId) {
        const cancelled = await cancelPaymentIntent(
          booking.stripePaymentIntentId
        );
        if (!cancelled.ok) {
          console.error(
            `[request] could not cancel authorisation for ${booking.id}: ${cancelled.error}`
          );
        }
      }
      if (booking.googleEventId && booking.googleCalendarId) {
        try {
          await removeCalendarEvent(booking);
          await storage.setGoogleEvent(booking.id, null, null);
        } catch (e) {
          console.error(`[request] calendar cleanup failed for ${booking.id}:`, e);
        }
      }
      const rejected = await storage.rejectBooking(booking.id);
      invalidateMergedBookings();
      // Optional operator note, shown to the guest verbatim. Trimmed and capped
      // so a stray paste can't bloat the email; blank means "no reason given"
      // and the email simply omits that section.
      const declineReason =
        typeof req.body?.reason === "string"
          ? req.body.reason.trim().slice(0, 600)
          : "";
      try {
        const target = rejected ?? booking;
        if (target.activityId === "stay") {
          await sendStayRequestDeclinedEmail(target, declineReason || undefined);
        } else {
          await sendRequestDeclinedEmail(target, declineReason || undefined);
        }
      } catch (e) {
        console.error(`[request] decline email failed for ${booking.id}:`, e);
      }
      res.json({ ok: true, booking: rejected ?? booking });
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/bookings/:id/release", requireAdmin, async (req, res, next) => {
    try {
      const existing = await storage.getBooking(String(req.params.id));
      // Same reasoning as /decline: release() deletes the row next, taking
      // stripePaymentIntentId with it. Any card authorisation not cancelled
      // first is orphaned — not charged, but left sitting on the guest's card
      // until Stripe lets it lapse on its own (~7 days), with no record left
      // in this system to go find and cancel it later.
      if (existing?.paymentMethod === "card" && existing?.stripePaymentIntentId) {
        const cancelled = await cancelPaymentIntent(
          existing.stripePaymentIntentId
        );
        if (!cancelled.ok) {
          console.error(
            `[release] could not cancel authorisation for ${existing.id}: ${cancelled.error}`
          );
        }
      }
      if (existing?.googleEventId && existing?.googleCalendarId) {
        try {
          await removeCalendarEvent(existing);
        } catch (e) {
          console.error("release calendar cleanup error", e);
        }
      }
      if (existing) {
        try {
          await removeBookingBuffers(
            existing.spaceId,
            new Date(existing.start).getTime(),
            new Date(existing.end).getTime()
          );
        } catch (e) {
          console.error("release buffer cleanup error", e);
        }
      }
      const ok = await storage.releaseBooking(String(req.params.id));
      invalidateMergedBookings();
      if (!ok) throw httpError(404, "Booking not found.");
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // ----- Add-on catalog -----
  app.get("/api/addons", async (_req, res, next) => {
    try {
      // Public endpoint: only active items.
      const list = await storage.listAddOns(false);
      res.json(list);
    } catch (e) {
      next(e);
    }
  });

  app.get("/api/admin/addons", requireAdmin, async (_req, res, next) => {
    try {
      const list = await storage.listAddOns(true);
      res.json(list);
    } catch (e) {
      next(e);
    }
  });

  app.post("/api/admin/addons", requireAdmin, async (req, res, next) => {
    try {
      const input = createAddOnSchema.parse(req.body);
      const created = await storage.createAddOn(input);
      res.status(201).json(created);
    } catch (e) {
      if (e instanceof ZodError) return next(httpError(400, fromZodError(e).toString()));
      next(e);
    }
  });

  app.patch("/api/admin/addons/:id", requireAdmin, async (req, res, next) => {
    try {
      const patch = updateAddOnSchema.parse(req.body);
      const updated = await storage.updateAddOn(String(req.params.id), patch);
      if (!updated) throw httpError(404, "Add-on not found.");
      res.json(updated);
    } catch (e) {
      if (e instanceof ZodError) return next(httpError(400, fromZodError(e).toString()));
      next(e);
    }
  });

  app.delete("/api/admin/addons/:id", requireAdmin, async (req, res, next) => {
    try {
      // Permanent hard delete. Safe for historical bookings: each booking stores
      // a snapshot of its add-ons (name/price/qty) in its own row, so removing
      // the catalog item doesn't alter past bookings. (Use the Deactivate toggle
      // to merely hide an item from guests while keeping it in the catalog.)
      const ok = await storage.deleteAddOn(String(req.params.id));
      if (!ok) throw httpError(404, "Add-on not found.");
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  // ----- Stripe (card payments with customer-borne surcharge) -----

  // Public: returns the publishable key + fee constants so the client can
  // initialize Stripe.js and render an accurate live preview of the surcharge.
  app.get("/api/stripe/config", (_req, res) => {
    const s = stripeStatus();
    res.json({
      mode: s.mode,
      publishableKey: getStripePublishableKey(),
      feePercent: s.feePercent,
      feeFixed: s.feeFixed,
    });
  });

  // Public: the current Lincoln Apartment stay nightly rate + minimum nights,
  // so the booking page can show pricing and validate the minimum before the
  // guest submits. Same settings the admin Lincoln Pricing tab edits — no
  // guest PII here, just two numbers, so no auth needed.
  app.get("/api/stay-pricing", (_req, res) => {
    res.json(getStayPricing());
  });

  // Public (rate-limited by booking id existence): creates or updates a
  // PaymentIntent for a card booking and returns the client secret so the
  // Stripe Element can mount. Zelle bookings should never hit this endpoint.
  app.post("/api/bookings/:id/stripe/intent", async (req, res, next) => {
    try {
      const booking = await storage.getBooking(String(req.params.id));
      if (!booking) throw httpError(404, "Booking not found.");
      if (booking.paymentMethod !== "card") {
        throw httpError(
          400,
          "This booking is set to Zelle. Card payments are only available when 'card' is chosen at booking time."
        );
      }
      if (booking.status === "confirmed") {
        throw httpError(409, "Booking already confirmed.");
      }
      const result = await createPaymentIntentForBooking(booking);
      if (!result.ok) {
        return res.status(502).json({
          ok: false,
          error: result.error ?? "Stripe error",
        });
      }
      if (result.paymentIntentId) {
        await storage.setStripePaymentIntent(booking.id, result.paymentIntentId);
      }
      res.json(result);
    } catch (e) {
      next(e);
    }
  });

  // Stripe webhook: verifies signature using the raw body captured by
  // express.json's verify callback (server/index.ts). On payment_intent
  // success we run the same confirm chain the admin button uses, so the
  // [HOLD] Google event is patched to confirmed and the guest email is sent.
  app.post("/api/webhooks/stripe", async (req, res, next) => {
    try {
      const sig = req.headers["stripe-signature"];
      const signature = Array.isArray(sig) ? sig[0] : sig;
      const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
      const verification = constructWebhookEvent({
        rawBody,
        signature,
      });
      if (!verification.ok) {
        console.error("[stripe] webhook verification failed:", verification.error);
        return res.status(400).json({ ok: false, error: verification.error });
      }
      const event = verification.event;
      switch (event.type) {
        case "payment_intent.succeeded": {
          const pi = event.data.object as {
            id: string;
            metadata?: Record<string, string>;
            amount?: number;
          };
          const meta = pi.metadata ?? {};

          // New flow (no-hold): the PaymentIntent was created without a
          // backing booking row. Materialize the booking now if the slot is
          // still available; otherwise auto-refund and email the customer.
          if (meta.bookingDraft === "1") {
            const draft = decodeDraftMetadata(meta);
            if (!draft) {
              console.error(
                `[stripe] webhook: PI ${pi.id} has bookingDraft=1 but metadata failed to decode`
              );
              // The card was charged but we can't build the booking — never let
              // this fail silently. Alert the owner with the PI + readable fields.
              try {
                await sendOwnerCardBookingFailedAlert({
                  paymentIntentId: pi.id,
                  amount: pi.amount != null ? pi.amount / 100 : undefined,
                  reason: "PaymentIntent metadata could not be decoded into a booking.",
                  metadata: meta,
                });
              } catch (e) {
                console.error(
                  `[stripe] owner alert (decode failure) failed for PI ${pi.id}:`,
                  e
                );
              }
              break;
            }
            // Idempotency check first — Stripe retries.
            const existing = await storage.findBookingByStripePaymentIntent(pi.id);
            if (existing) {
              console.log(
                `[stripe] webhook: booking ${existing.id} already materialized for PI ${pi.id}, skipping`
              );
              break;
            }
            const result = await storage.createConfirmedBookingFromDraft({
              spaceId: draft.spaceId,
              activityId: draft.activityId,
              start: draft.start,
              end: draft.end,
              guest: draft.guest,
              guestCount: draft.guestCount,
              activityNote: draft.activityNote ?? null,
              alcohol: draft.alcohol,
              addons: draft.addons,
              cardFeeAmount: draft.cardFeeAmount,
              promoCode: draft.promoCode ?? null,
              stripePaymentIntentId: pi.id,
              paidAt: Date.now(),
            });
            invalidateMergedBookings();
            if (!result.ok) {
              // Race: slot was taken between Book Now and payment success.
              console.warn(
                `[stripe] slot conflict during card confirm for PI ${pi.id}: ${result.reason}. Auto-refunding.`
              );
              try {
                await refundPaymentIntent(pi.id, "requested_by_customer");
              } catch (e) {
                console.error(
                  `[stripe] auto-refund failed for PI ${pi.id}:`,
                  e
                );
              }
              try {
                await sendSlotTakenRefundEmail({
                  to: draft.guest.email,
                  guestFirstName: draft.guest.firstName,
                  spaceId: draft.spaceId,
                  start: draft.start,
                  end: draft.end,
                  refundAmount: draft.customerTotal,
                  paymentIntentId: pi.id,
                });
              } catch (e) {
                console.error(
                  `[stripe] slot-taken email failed for PI ${pi.id}:`,
                  e
                );
              }
              // Also tell the owner money came in and was refunded.
              try {
                await sendOwnerCardBookingFailedAlert({
                  paymentIntentId: pi.id,
                  amount: pi.amount != null ? pi.amount / 100 : undefined,
                  reason: `Slot was taken before payment cleared (${result.reason}); card auto-refunded.`,
                  metadata: meta,
                });
              } catch (e) {
                console.error(
                  `[stripe] owner alert (slot conflict) failed for PI ${pi.id}:`,
                  e
                );
              }
              break;
            }
            // Successful materialization. Push to Google Calendar and send
            // the customer the regular confirmation email.
            const booking = result.booking;
            // Retire the guest's own superseded Zelle hold FIRST, before
            // buffers are placed below — its tentative [HOLD] event would
            // otherwise look like a real occupant and suppress the buffer on
            // that side permanently.
            await releaseSupersededOwnHolds(booking);
            try {
              const calendar = await pushBookingToCalendar(booking);
              if (
                calendar.ok &&
                calendar.mode === "live" &&
                "eventId" in calendar &&
                calendar.eventId
              ) {
                await storage.setGoogleEvent(
                  booking.id,
                  calendar.eventId as string,
                  booking.googleCalendarId ?? null
                );
              }
            } catch (e) {
              console.error(
                `[stripe] calendar push failed for ${booking.id}:`,
                e
              );
            }
            try {
              await sendConfirmationEmail(booking);
            } catch (e) {
              console.error(
                `[stripe] customer confirmation email failed for ${booking.id}:`,
                e
              );
            }
            // Auto-send entry instructions alongside the confirmation email.
            await sendDirectBookingInstructions(booking);
            // Owner alert: tell the operator a card booking just landed.
            try {
              await sendOwnerBookingAlert(booking);
            } catch (e) {
              console.error(
                `[stripe] owner alert failed for ${booking.id}:`,
                e
              );
            }
            // Place 30-min buffers before/after this confirmed card booking.
            try {
              await applyBookingBuffers(
                booking.spaceId,
                new Date(booking.start).getTime(),
                new Date(booking.end).getTime()
              );
            } catch (e) {
              console.error(`[stripe] buffer placement failed for ${booking.id}:`, e);
            }
            console.log(
              `[stripe] webhook: materialized confirmed booking ${booking.id} from PI ${pi.id}`
            );
            break;
          }

          // Legacy flow: PI was created against an existing pending booking
          // row (the old card path before we removed the hold). Kept here so
          // any bookings created by the previous deploy still get confirmed
          // when their card clears.
          const bookingId =
            meta.bookingId ??
            (await storage.findBookingByStripePaymentIntent(pi.id))?.id;
          if (!bookingId) {
            console.warn(
              `[stripe] webhook payment_intent.succeeded received but no booking id resolvable for PI ${pi.id}`
            );
            try {
              await sendOwnerCardBookingFailedAlert({
                paymentIntentId: pi.id,
                amount: pi.amount != null ? pi.amount / 100 : undefined,
                reason: "Payment succeeded but no booking id was resolvable (no draft metadata, no matching row).",
                metadata: meta,
              });
            } catch (e) {
              console.error(
                `[stripe] owner alert (no resolvable booking) failed for PI ${pi.id}:`,
                e
              );
            }
            break;
          }
          const existing = await storage.getBooking(bookingId);
          if (!existing) {
            console.warn(
              `[stripe] webhook for unknown booking ${bookingId} (PI ${pi.id})`
            );
            break;
          }
          if (existing.status === "confirmed") {
            await storage.markPaid(bookingId, Date.now());
            break;
          }
          await storage.markPaid(bookingId, Date.now());
          await storage.setStripePaymentIntent(bookingId, pi.id);
          try {
            await runConfirmChain(bookingId);
          } catch (e) {
            console.error(
              `[stripe] confirm chain failed for ${bookingId} (PI ${pi.id}):`,
              e
            );
          }
          break;
        }
        // Manual-capture authorisation succeeded on an out-of-hours request: the
        // card is reserved but NOT charged. Record it so the admin list can show
        // "card authorised" and the operator knows approving will capture
        // cleanly. Capture itself only happens when they accept.
        case "payment_intent.amount_capturable_updated": {
          const pi = event.data.object as {
            id: string;
            metadata?: Record<string, string>;
          };
          const bookingId =
            pi.metadata?.bookingId ??
            (await storage.findBookingByStripePaymentIntent(pi.id))?.id;
          if (!bookingId) {
            console.warn(
              `[stripe] authorisation for PI ${pi.id} but no booking resolvable`
            );
            break;
          }
          await storage.setCardAuthorized(bookingId, Date.now());
          invalidateMergedBookings();
          console.log(
            `[stripe] request ${bookingId} card authorised (PI ${pi.id}) — awaiting operator decision`
          );
          break;
        }

        case "payment_intent.payment_failed": {
          const pi = event.data.object as {
            id: string;
            last_payment_error?: { message?: string };
          };
          console.warn(
            `[stripe] payment failed for PI ${pi.id}: ${pi.last_payment_error?.message ?? "(no message)"}`
          );
          break;
        }
        default:
          // Other events are acknowledged but not acted on for now.
          break;
      }
      res.json({ received: true });
    } catch (e) {
      next(e);
    }
  });

  // ----- Peerspace email-reply agent -----
  //
  // Inbound is handled by the Gmail IMAP poller (server/gmail-inbound.ts),
  // started below in startGmailInboundPoller() — it reads Peerspace emails from
  // the linked Gmail and feeds them into storage + Claude. The admin Inbox
  // endpoints here let an operator review/approve the drafts it produces.

  // Admin Inbox: list every conversation with its full message + draft history.
  app.get(
    "/api/admin/agent/conversations",
    requireAdmin,
    async (_req, res, next) => {
      try {
        res.json(await storage.listAgentConversations());
      } catch (e) {
        next(e);
      }
    }
  );

  // Admin Inbox: act on a draft — approve (send), reject, or save an edit.
  app.post(
    "/api/admin/agent/drafts/:id/action",
    requireAdmin,
    async (req, res, next) => {
      try {
        const { action, editedBody, teach } = agentDraftActionSchema.parse(req.body);
        const draft = await storage.getAgentDraft(String(req.params.id));
        if (!draft) throw httpError(404, "Draft not found.");
        if (draft.status === "sent") {
          throw httpError(409, "This draft has already been sent.");
        }

        if (action === "edit") {
          if (!editedBody) {
            throw httpError(400, "editedBody is required to edit a draft.");
          }
          await storage.updateAgentDraft(draft.id, { editedBody });
          return res.json({ ok: true });
        }

        if (action === "reject") {
          await storage.updateAgentDraft(draft.id, {
            status: "rejected",
            reviewedAt: Date.now(),
          });
          return res.json({ ok: true });
        }

        // approve → send the reply back into the Peerspace thread.
        const convo = await storage.getAgentConversation(draft.conversationId);
        if (!convo) throw httpError(404, "Conversation not found.");
        // Persist a last-second edit passed alongside approve.
        if (editedBody && editedBody !== draft.editedBody) {
          await storage.updateAgentDraft(draft.id, { editedBody });
        }
        const finalBody =
          editedBody ?? draft.editedBody ?? draft.proposedBodyText;
        if (!finalBody) {
          throw httpError(400, "This draft has no body to send.");
        }
        const subject =
          draft.proposedSubject ??
          (convo.subject
            ? /^re:/i.test(convo.subject)
              ? convo.subject
              : `Re: ${convo.subject}`
            : "Re: Your Studio Clyx inquiry");

        const sent = await deliverReply({
          conversation: convo,
          draftId: draft.id,
          subject,
          text: finalBody,
        });
        if (!sent.ok) {
          return res.status(502).json({ ok: false, error: sent.error });
        }

        // Optionally teach the bot: append the guest's question + this answer to
        // the knowledge base so similar questions can be answered automatically.
        if (teach) {
          const lastInbound = [...convo.messages]
            .reverse()
            .find((m) => m.direction === "inbound");
          appendLearnedAnswer(lastInbound?.bodyText ?? convo.subject ?? "", finalBody);
        }

        res.json({ ok: true, simulated: sent.simulated, taught: Boolean(teach) });
      } catch (e) {
        if (e instanceof ZodError) {
          return next(httpError(400, fromZodError(e).toString()));
        }
        next(e);
      }
    }
  );

  // Admin Inbox: on-demand — (re)generate an AI draft reply for a
  // conversation's latest guest message. Lets staff ask for a suggestion
  // instead of relying on the poller's automatic draft. Requires AGENT_ENABLED.
  app.post(
    "/api/admin/agent/conversations/:id/suggest",
    requireAdmin,
    async (req, res, next) => {
      try {
        if (!agentEnabled()) {
          throw httpError(
            400,
            "The reply assistant is off. Set AGENT_ENABLED=true to use suggestions."
          );
        }
        const convo = await storage.getAgentConversation(String(req.params.id));
        if (!convo) throw httpError(404, "Conversation not found.");
        const lastInbound = [...convo.messages]
          .reverse()
          .find((m) => m.direction === "inbound");
        if (!lastInbound) {
          throw httpError(400, "No guest message to reply to yet.");
        }
        await generateDraftForConversation(convo.id, lastInbound.id);
        res.json({ ok: true });
      } catch (e) {
        next(e);
      }
    }
  );

  // Admin: read the effective knowledge base (DB override or file default) for
  // the browser editor.
  app.get(
    "/api/admin/agent/knowledge",
    requireAdmin,
    (_req, res) => {
      const eff = getEffectiveKnowledge();
      res.json({
        text: eff.text ?? "",
        source: eff.source,
        fileDefaultAvailable: Boolean(getKnowledgeFileDefault()),
      });
    }
  );

  // Admin: save an edited knowledge base (persists in the DB; takes effect on the
  // next draft — no redeploy).
  app.put(
    "/api/admin/agent/knowledge",
    requireAdmin,
    (req, res, next) => {
      try {
        const { text } = agentKnowledgeUpdateSchema.parse(req.body);
        saveKnowledge(text);
        res.json({ ok: true, source: "db" });
      } catch (e) {
        if (e instanceof ZodError) {
          return next(httpError(400, fromZodError(e).toString()));
        }
        next(e);
      }
    }
  );

  // Admin: discard the DB override and revert to the committed file default.
  app.delete(
    "/api/admin/agent/knowledge",
    requireAdmin,
    (_req, res) => {
      resetKnowledgeToFile();
      res.json({ ok: true, source: getEffectiveKnowledge().source });
    }
  );

  // Admin: read/save the booking entry-instruction templates (DB-only; they
  // contain door codes and are never committed to the repo).
  app.get("/api/admin/agent/instructions", requireAdmin, (_req, res) => {
    res.json({ instructions: getInstructionTemplates() });
  });

  app.put("/api/admin/agent/instructions", requireAdmin, (req, res, next) => {
    try {
      const { instructions } = agentInstructionsUpdateSchema.parse(req.body);
      saveInstructionTemplates(instructions);
      res.json({ ok: true });
    } catch (e) {
      if (e instanceof ZodError) {
        return next(httpError(400, fromZodError(e).toString()));
      }
      next(e);
    }
  });

  // Admin: read/save Lincoln Apartment's monthly-stay nightly rate + minimum
  // nights. Configuration only for now — see server/stay-pricing.ts for why
  // nothing guest-facing reads this yet.
  app.get("/api/admin/stay-pricing", requireAdmin, (_req, res) => {
    res.json(getStayPricing());
  });

  app.put("/api/admin/stay-pricing", requireAdmin, (req, res, next) => {
    try {
      const pricing = stayPricingSchema.parse(req.body);
      saveStayPricing(pricing);
      res.json({ ok: true });
    } catch (e) {
      if (e instanceof ZodError) {
        return next(httpError(400, fromZodError(e).toString()));
      }
      next(e);
    }
  });

  // ----- Building buzzer (Twilio Voice webhook) -----
  app.all("/api/voice/door", (req, res) => {
    const from =
      ((req.body && (req.body as Record<string, unknown>).From) ||
        (req.query && (req.query as Record<string, unknown>).From) ||
        "unknown") as string;
    const open =
      (process.env.DOOR_AUTO_OPEN_ENABLED ?? "").toLowerCase() === "true";
    console.log(
      `[door] buzzer call from ${from}; ${open ? "auto-opening (if caller allowed)" : "forwarding/hangup"}`
    );
    res.type("text/xml").send(doorEntryTwiml(String(from), doorBaseUrl(req)));
  });

  // Sustained DTMF open-tone as audio (the held-key fix). Served so Twilio can
  // <Play> a long tone instead of the short <Play digits> beep. Twilio caches
  // <Play> media by URL; without no-cache it can keep serving a stale/broken
  // version, so force a fresh fetch every call.
  app.get("/api/voice/tone.wav", (_req, res) => {
    const wav = buildDtmfWav(doorOpenDigit(), doorToneSeconds());
    res.set("Cache-Control", "no-cache, no-store, must-revalidate");
    res.set("Pragma", "no-cache");
    res.type("audio/wav").send(wav);
  });

  // After the ring-first <Dial>: if you answered ("completed") you handled it;
  // otherwise (no-answer/busy/failed) auto-open because you missed the call.
  app.all("/api/voice/door/after", (req, res) => {
    const status = (
      (req.body && (req.body as Record<string, unknown>).DialCallStatus) ||
      (req.query && (req.query as Record<string, unknown>).DialCallStatus) ||
      ""
    )
      .toString()
      .toLowerCase();
    if (status === "completed") {
      console.log("[door] ring-first: you answered; not auto-opening");
      res.type("text/xml").send(`<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`);
    } else {
      console.log(`[door] ring-first: missed (${status || "no status"}); auto-opening`);
      res.type("text/xml").send(openToneTwiml(doorBaseUrl(req)));
    }
  });

  // ----- Integration status (admin callout) -----
  app.get("/api/integrations/status", (_req, res) => {
    const m = process.memoryUsage();
    const mb = (n: number) => Math.round(n / 1024 / 1024);
    // heap_size_limit reflects --max-old-space-size, so it confirms whether the
    // NODE_OPTIONS heap cap actually took effect (~400 => 384 cap applied;
    // ~2000+ => not applied / default).
    let heapLimitMb = 0;
    try {
      heapLimitMb = mb(v8.getHeapStatistics().heap_size_limit);
    } catch {
      /* ignore */
    }
    res.json({
      ...integrationsStatus(),
      stripe: stripeStatus(),
      agent: agentStatus(),
      gmail: gmailStatus(),
      gmailInbound: gmailInboundStatus(),
      memory: {
        rssMb: mb(m.rss), // total process memory (what Render limits)
        heapUsedMb: mb(m.heapUsed),
        heapTotalMb: mb(m.heapTotal),
        externalMb: mb(m.external),
        heapLimitMb, // ~400 confirms --max-old-space-size=384 is active
        uptimeMin: Math.round(process.uptime() / 60),
      },
    });
  });

  // Log memory every 2 min so Render logs show the trend and catch the spike
  // before an OOM restart. Helps pin down what's growing.
  setInterval(() => {
    const m = process.memoryUsage();
    const mb = (n: number) => Math.round(n / 1024 / 1024);
    console.log(
      `[mem] rss=${mb(m.rss)}MB heapUsed=${mb(m.heapUsed)}MB heapTotal=${mb(m.heapTotal)}MB external=${mb(m.external)}MB uptime=${Math.round(process.uptime() / 60)}min`
    );
  }, 2 * 60 * 1000).unref();

  return httpServer;
}

// Pull a 60-day window of busy events from each live space calendar and
// represent them as synthetic confirmed bookings so the client scheduler
// blocks those slots.
async function mergeGoogleCalendarBusy(
  internal: BookingDto[]
): Promise<BookingDto[]> {
  const spaceIds = Object.keys(SPACE_CALENDAR_ENV) as BookingDto["spaceId"][];
  const now = new Date();
  const windowStart = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  // Must cover the whole bookable range: guests can book up to
  // BOOKING_WINDOW_MONTHS out, so Google-blocked slots that far ahead have to be
  // merged too — otherwise the scheduler shows them as free. (~31 days/mo + a few
  // days of slack.)
  const windowEnd = new Date(
    now.getTime() + (BOOKING_WINDOW_MONTHS * 31 + 7) * 24 * 60 * 60 * 1000
  );

  // Fetch every live calendar, then let planCalendarMerge decide what each
  // event means (ours / ours-but-moved / external). The rules live in
  // server/calendar-merge.ts so they can be unit-tested directly.
  const eventsBySpace: SpaceEvents[] = [];
  await Promise.all(
    spaceIds.filter(isCalendarLiveForSpace).map(async (spaceId) => {
      const result = await listEventsForSpace(spaceId, windowStart, windowEnd);
      if (!result.ok) return;
      eventsBySpace.push({ spaceId, events: result.events });
    })
  );

  const plan = planCalendarMerge({ internal, eventsBySpace });

  const merged: BookingDto[] = [...internal];
  for (const { spaceId, event } of plan.externals) {
    merged.push({
      id: `gcal-${event.id}`,
      spaceId,
      activityId: "production",
      start: event.start,
      end: event.end,
      status: "confirmed",
      guest: {
        firstName: event.summary?.slice(0, 60) || "External",
        lastName: "booking",
        email: "calendar@google",
      },
      guestCount: 1,
      alcohol: false,
      addons: [],
      paymentMethod: "zelle",
      cardFeeAmount: 0,
      createdAt: Date.now(),
      source: "google",
    });
  }

  // Reconcile operator moves: persist the new space, and patch this response in
  // place so the change shows immediately rather than on the next poll.
  // Self-limiting — once the row matches the calendar the event reads as
  // "ours, where expected" and no further writes happen.
  for (const move of plan.moves) {
    const calendarId = calendarIdForSpace(move.toSpaceId);
    try {
      await storage.setBookingSpace(
        move.bookingId,
        move.toSpaceId,
        calendarId ?? null
      );
      const idx = merged.findIndex((b) => b.id === move.bookingId);
      if (idx !== -1) {
        merged[idx] = {
          ...merged[idx],
          spaceId: move.toSpaceId,
          googleCalendarId: calendarId ?? undefined,
        };
      }
      console.log(
        `[calendar-sync] booking ${move.bookingId} re-homed ${move.fromSpaceId} -> ${move.toSpaceId} (Google event moved by an operator)`
      );
    } catch (e) {
      console.error(
        `[calendar-sync] failed to re-home ${move.bookingId} to ${move.toSpaceId}:`,
        e
      );
    }
  }

  // Follow operator re-times. Unlike a space change this moves the price, so the
  // old and new totals are logged — the operator collects any extension
  // manually (Zelle), and for an already-charged card booking the difference has
  // to be collected separately, which the log calls out explicitly.
  for (const retime of plan.retimes) {
    const idx = merged.findIndex((b) => b.id === retime.bookingId);
    const before = idx !== -1 ? merged[idx] : null;
    if (!before) continue;
    try {
      // Normalise to the ...Z form every other row uses. Google returns
      // offset-bearing strings ("2026-10-01T09:00:00-04:00"); storing those
      // verbatim is the same instant but leaves one row in a different format
      // from the other 129, which is confusing to read and to diff.
      const toStart = new Date(retime.toStart).toISOString();
      const toEnd = new Date(retime.toEnd).toISOString();
      await storage.setBookingTime(retime.bookingId, toStart, toEnd);
      const after: BookingDto = {
        ...before,
        start: toStart,
        end: toEnd,
      };
      merged[idx] = after;

      const oldTotal = computeBookingPricing(before).total;
      const newTotal = computeBookingPricing(after).total;
      const hrs = (s: string, e: string) =>
        ((new Date(e).getTime() - new Date(s).getTime()) / 3_600_000).toFixed(2);
      console.log(
        `[calendar-sync] booking ${retime.bookingId} re-timed ` +
          `${retime.fromStart} -> ${retime.toStart} / ${retime.fromEnd} -> ${retime.toEnd} ` +
          `(${hrs(retime.fromStart, retime.fromEnd)}h -> ${hrs(retime.toStart, retime.toEnd)}h, ` +
          `total $${oldTotal.toFixed(2)} -> $${newTotal.toFixed(2)})`
      );
      if (Math.abs(newTotal - oldTotal) >= 0.01) {
        const verb = newTotal > oldTotal ? "COLLECT" : "REFUND";
        console.warn(
          `[calendar-sync] ${verb} $${Math.abs(newTotal - oldTotal).toFixed(2)} ` +
            `for ${retime.bookingId} (${before.paymentMethod}${before.paidAt ? ", already charged" : ""}) ` +
            `— price follows the calendar but no payment is taken automatically`
        );
      }

      // Buffers were placed around the old slot; re-running moves them. It
      // replaces its own tagged buffers rather than stacking new ones.
      if (after.status === "confirmed") {
        try {
          await applyBookingBuffers(
            after.spaceId,
            new Date(after.start).getTime(),
            new Date(after.end).getTime()
          );
        } catch (e) {
          console.error(
            `[calendar-sync] buffer refresh failed for ${retime.bookingId}:`,
            e
          );
        }
      }
    } catch (e) {
      console.error(
        `[calendar-sync] failed to re-time ${retime.bookingId}:`,
        e
      );
    }
  }

  return merged;
}
