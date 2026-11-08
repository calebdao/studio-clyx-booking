import { applyPromo, isPromoSingleUse, type PromoResult } from "@shared/schema";
import { bookingBlocksAvailability } from "@shared/availability";
import type { BookingDto } from "@shared/schema";

// ---------------------------------------------------------------------------
// Server-side promo evaluation, layering PER-CUSTOMER single-use enforcement
// on top of the shared pure applyPromo. Kept as a pure function (bookings
// passed in, nothing imported from storage) so it can be unit-tested without a
// database, the same pattern as calendar-merge.ts and availability.ts.
//
// "Redeemed" is scoped to the guest: some OTHER booking from the SAME email
// currently references this code and would still block availability (an
// active hold, a pending request, or a confirmed booking) — reusing
// bookingBlocksAvailability rather than inventing a second definition of
// "still alive." A rejected booking or an expired hold frees it again for that
// guest automatically: no redemption table, no expiry job, no cleanup.
//
// Different guests never contend with each other — each gets their own single
// use. Contention only arises within one guest's own bookings (so they can't
// stack the discount across two concurrent holds before either confirms).
// ---------------------------------------------------------------------------

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isPromoRedeemedAmong(
  bookings: BookingDto[],
  code: string,
  guestEmail: string,
  /** Exclude this booking's own row — a booking must never see itself as a
   *  prior redemption of its own code. Omit when no row exists yet. */
  excludeBookingId?: string
): boolean {
  const target = code.trim().toUpperCase();
  const email = normalizeEmail(guestEmail);
  if (!target || !email) return false;
  return bookings.some(
    (b) =>
      b.id !== excludeBookingId &&
      (b.promoCode ?? "").trim().toUpperCase() === target &&
      normalizeEmail(b.guest.email) === email &&
      bookingBlocksAvailability(b)
  );
}

export function applyPromoWithRedemption(args: {
  base: number;
  hours: number;
  activityId?: string | null;
  rawCode: string | null | undefined;
  startIso: string;
  guestEmail: string;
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

  if (
    isPromoRedeemedAmong(
      args.bookings,
      result.code,
      args.guestEmail,
      args.excludeBookingId
    )
  ) {
    return {
      applied: false,
      code: "",
      label: "",
      detail: "",
      reason: "You've already used this code.",
      discount: 0,
    };
  }
  return result;
}
