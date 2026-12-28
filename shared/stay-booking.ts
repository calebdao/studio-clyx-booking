// ---------------------------------------------------------------------------
// Lincoln Apartment monthly stays: date math + pricing, shared so the client
// (date-range picker, live price preview) and the server (the authoritative
// check on submit) can never disagree about a night count or a dollar figure.
//
// A stay runs from a check-in DATE to a check-out DATE (calendar days, not
// clock times the guest picks) at fixed, Airbnb-convention hours — 3:00 PM
// check-in, 11:00 AM check-out, New York time. Nights = the number of
// calendar days between the two dates. This is a judgment call (not asked
// for specifically) made to avoid guests needing to also pick arrival/
// departure clock times; easy to change later by adjusting the two hour
// constants below, nothing else depends on the specific values.
//
// DST-correct NY wall-clock -> UTC conversion. Same structural pattern as
// server/booking-buffers.ts's nyWallToEpoch and client booking-data.ts's
// nyWallToUtc — written fresh here (not imported from either) because this
// module has to load from both a plain Node server context and a Vite client
// bundle with no drizzle/server-only dependencies pulled in either direction.
// ---------------------------------------------------------------------------

export const STAY_CHECK_IN_HOUR = 15; // 3:00 PM NY
export const STAY_CHECK_OUT_HOUR = 11; // 11:00 AM NY
const NY_TIME_ZONE = "America/New_York";

/** Minutes America/New_York is offset from UTC at a given instant (handles EDT/EST). */
function nyOffsetMinutes(utc: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NY_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(utc);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asIfUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second")
  );
  return (asIfUtc - utc.getTime()) / 60000;
}

/** A New York wall-clock date+hour -> the UTC epoch ms it actually is, DST-correct. */
function nyDateAtHourToEpoch(dateStr: string, hour: number): number {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, mo - 1, d, hour, 0, 0);
  let off = nyOffsetMinutes(new Date(guess));
  let epoch = guess - off * 60000;
  off = nyOffsetMinutes(new Date(epoch)); // refine across the DST edge itself
  epoch = guess - off * 60000;
  return epoch;
}

/** YYYY-MM-DD -> epoch ms at midnight UTC, purely for day-count arithmetic
 *  (not wall-clock — the actual check-in/out instants use nyDateAtHourToEpoch). */
function dateStrToUtcMidnight(dateStr: string): number {
  const [y, mo, d] = dateStr.split("-").map(Number);
  return Date.UTC(y, mo - 1, d);
}

/** /^\d{4}-\d{2}-\d{2}$/ with real calendar validity (rejects 2027-02-30 etc). */
export function isValidDateStr(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, mo, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

export interface StayWindow {
  /** ISO instant of check-in (3:00 PM NY on checkInDate). */
  start: string;
  /** ISO instant of check-out (11:00 AM NY on checkOutDate). */
  end: string;
  nights: number;
}

export type StayDateValidation =
  | ({ ok: true } & StayWindow)
  | { ok: false; reason: string };

/**
 * Validate a (checkInDate, checkOutDate) pair and turn it into the actual
 * booking window. The single function both the client preview and the server
 * route call, so "how many nights is this" and "is it long enough" can never
 * drift between the two.
 */
export function validateStayDates(args: {
  checkInDate: string;
  checkOutDate: string;
  minNights: number;
}): StayDateValidation {
  if (!isValidDateStr(args.checkInDate) || !isValidDateStr(args.checkOutDate)) {
    return { ok: false, reason: "Enter valid check-in and check-out dates." };
  }
  const nights = Math.round(
    (dateStrToUtcMidnight(args.checkOutDate) - dateStrToUtcMidnight(args.checkInDate)) /
      86_400_000
  );
  if (nights <= 0) {
    return { ok: false, reason: "Check-out must be after check-in." };
  }
  if (nights < args.minNights) {
    return {
      ok: false,
      reason: `This stay needs a minimum of ${args.minNights} night${
        args.minNights === 1 ? "" : "s"
      }.`,
    };
  }
  return {
    ok: true,
    start: new Date(
      nyDateAtHourToEpoch(args.checkInDate, STAY_CHECK_IN_HOUR)
    ).toISOString(),
    end: new Date(
      nyDateAtHourToEpoch(args.checkOutDate, STAY_CHECK_OUT_HOUR)
    ).toISOString(),
    nights,
  };
}

/** NY calendar date (YYYY-MM-DD) of an ISO instant. */
export function nyDateStrOf(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: NY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

/**
 * The inverse of validateStayDates' date math: given a booking's already-
 * stored start/end instants, recover the night count. Used once the booking
 * row exists (pricing emails, admin display) rather than storing nights as its
 * own field — start/end stay the single source of truth, same as every other
 * booking's duration is derived from start/end rather than cached.
 */
export function nightsFromWindow(startIso: string, endIso: string): number {
  return Math.round(
    (dateStrToUtcMidnight(nyDateStrOf(endIso)) -
      dateStrToUtcMidnight(nyDateStrOf(startIso))) /
      86_400_000
  );
}

/** nightlyRate x nights. No guest surcharge, alcohol fee, cleaning fee, add-ons,
 *  or promo codes — none of the hourly studio pricing concepts apply to a
 *  residential stay. Card processing fee is computed by the caller (same
 *  computeCardSurcharge used everywhere else) and is never refundable per the
 *  Firm cancellation policy, so it's kept out of this function entirely. */
export function computeStayBaseTotal(args: {
  nightlyRate: number;
  nights: number;
}): number {
  return Math.round(args.nightlyRate * args.nights * 100) / 100;
}
