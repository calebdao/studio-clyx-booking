import { applyPromo, isPromoSingleUse, type PromoResult } from "@shared/schema";
import { bookingBlocksAvailability } from "@shared/availability";
import type { BookingDto } from "@shared/schema";

// ---------------------------------------------------------------------------
// Server-side promo evaluation, layering single-use enforcement on top of the
// shared pure applyPromo. Kept as a pure function (bookings passed in, nothing
// imported from storage) so it can be unit-tested without a database, the same
// pattern as calendar-merge.ts and availability.ts.
//
// "Redeemed" = some OTHER booking currently references this code and would
// still block availability (an active hold, a pending request, or a confirmed
// booking) — reusing bookingBlocksAvailability rather than inventing a second
// definition of "still alive". A rejected booking or an expired hold frees the
// code again automatically: no redemption table, no expiry job, no cleanup.
// ---------------------------------------------------------------------------

export function isPromoRedeemedAmong(
  bookings: BookingDto[],
  code: string,
  /** Exclude this booking's own row — a booking must never see itself as a
   *  prior redemption of its own code. Omit when no row exists yet. */
  excludeBookingId?: string
): boolean {
  const target = code.trim().toUpperCase();
  if (!target) return false;
  return bookings.some(
    (b) =>
      b.id !== excludeBookingId &&
      (b.promoCode ?? "").trim().toUpperCase() === target &&
      bookingBlocksAvailability(b)
  );
}

export function applyPromoWithRedemption(args: {
  base: number;
  hours: number;
  activityId?: string | null;
  rawCode: string | null | undefined;
  startIso: string;
  bookings: BookingDto[];
  excludeBookingId?: string;
}): PromoResult {
  const result = applyPromo({
    base: args.base,
    hours: args.hours,
    activityId: args.activityId,
    rawCode: args.rawCode,
    startIso: args.startIso,
  });
  if (!result.applied) return result;
  if (!isPromoSingleUse(result.code)) return result;

  if (isPromoRedeemedAmong(args.bookings, result.code, args.excludeBookingId)) {
    return {
      applied: false,
      code: "",
      label: "",
      detail: "",
      reason: "This code has already been used.",
      discount: 0,
    };
  }
  return result;
}
