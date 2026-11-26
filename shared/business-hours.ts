// ---------------------------------------------------------------------------
// STANDARD_HOURS_LABEL — guest-facing copy only.
//
// This used to also define the out-of-hours APPROVAL GATE (a booking outside
// these hours became a request an operator had to accept or decline). That
// feature was removed: every booking instant-books by card now, any hour.
// requiresApprovalForWindow / REQUEST_HOLD_DURATION_MINUTES / nyMinutesOfDay
// went with it, since nothing could call them any more.
//
// What's left: sendRequestDeclinedEmail (server/integrations.ts) still uses
// the label below in its copy — it's the one function that can still fire,
// for any out-of-hours request made before the gate was removed and not yet
// resolved. Once no such request can possibly exist, this file can go too.
// ---------------------------------------------------------------------------

/** Earliest a standard session may START (New York local). */
export const STANDARD_HOURS_START_HOUR = 8; // 8:00 AM
/** Latest a standard session may END (New York local). 24 = midnight. */
export const STANDARD_HOURS_END_HOUR = 24; // 12:00 AM

/** "8:00 AM" / "12:00 AM" — for guest-facing copy. */
function hourLabel(hour24: number): string {
  const h = hour24 % 24;
  const suffix = h < 12 ? "AM" : "PM";
  const display = h % 12 === 0 ? 12 : h % 12;
  return `${display}:00 ${suffix}`;
}

/** e.g. "8:00 AM to 12:00 AM" — single source for the copy. */
export const STANDARD_HOURS_LABEL = `${hourLabel(
  STANDARD_HOURS_START_HOUR
)} to ${hourLabel(STANDARD_HOURS_END_HOUR)}`;
