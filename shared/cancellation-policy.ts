export const CANCELLATION_CONTACT_LINE =
  "To cancel or reschedule please call Gladys at +1 646 384 4403 or Caleb at +1 646 384 2698.";

export const CANCELLATION_POLICY_TITLE = "Studio Clyx — Cancellation Policy";

export const CANCELLATION_POLICY_ITEMS = [
  "Cancellations 7+ days before the scheduled start time: Eligible for a full refund.",
  "Cancellations within 7 days of the scheduled start time: 50% of the booking total is non-refundable.",
  "Cancellations within 24 hours of the scheduled start time or no-shows: Non-refundable.",
  "Bookings made within 7 days of the session: The above policy still applies based on the time remaining before the booking start time. Sessions booked within 24 hours are final and non-refundable.",
  "Late arrivals / early departures: Booking time is not extended, and unused time is non-refundable.",
];

export const CANCELLATION_POLICY_ACKNOWLEDGEMENT =
  "By confirming the booking, you acknowledge and agree to this cancellation policy.";

// ----- Lincoln Apartment monthly-stay policy (Firm) -----
//
// Deliberately NOT a tiered refund like the hourly policy above. A stay is a
// 30+ night hold on the apartment's availability, charged in full by card in
// one shot at booking (there's no running balance to bill against the way
// Airbnb's own long-term tiers assume, since those rely on month-to-month
// billing). Firm was chosen because a cancelled month can't be easily
// backfilled the way a cancelled 3-hour studio session can.
//
// Content only, same as server/stay-pricing.ts — nothing guest-facing reads
// this yet. There's no "book a stay" flow live to show it in.
export const STAY_CANCELLATION_POLICY_TITLE =
  "Studio Clyx — Lincoln Apartment Monthly Stay Cancellation Policy (Firm)";

export const STAY_CANCELLATION_POLICY_ITEMS = [
  "Cancellations 30+ days before the scheduled check-in date: Eligible for a full refund of the stay total, minus the non-refundable card processing fee (see below).",
  "Cancellations within 30 days of the scheduled check-in date, no-shows, or cancellations after check-in: Non-refundable. The full stay total is forfeited.",
  "The card processing fee is never refunded, under any circumstance — including a full refund under the 30+ day window above.",
  "Bookings made within 30 days of the check-in date: The 30-day window has already passed at the time of booking, so these are non-refundable from the moment they're confirmed.",
  "Early checkout: Leaving before the end of the booked stay, for any reason, does not refund the unused nights.",
];

export const STAY_CANCELLATION_POLICY_ACKNOWLEDGEMENT =
  "By confirming this booking, you acknowledge and agree to this cancellation policy, and that the full stay total is charged to your card at the time of booking.";
