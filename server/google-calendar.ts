// Studio Clyx — minimal Google Calendar v3 client.
//
// We avoid adding `googleapis` as a dependency: a service-account JWT plus a
// couple of `fetch` calls is all we need. Behavior:
//
//   - parseServiceAccount(): reads GOOGLE_SERVICE_ACCOUNT_JSON, validates it,
//     caches the parsed result. Returns null in simulation mode.
//   - getAccessToken(): mints a short-lived OAuth access token using a signed
//     JWT (RS256) and caches it until ~5 minutes before expiry.
//   - listEventsForSpace(spaceId, timeMin, timeMax): returns busy windows from
//     the per-space calendar. Used by the conflict checker to honor existing
//     Peerspace/Giggster bookings synced into Google Calendar.
//   - insertEventForBooking(booking): creates an event on the per-space
//     calendar when a booking is confirmed.
//
// All entry points return a discriminated result so callers can render a
// per-booking status without throwing. Errors NEVER block the booking
// itself — if Google is down, we still let the booking through and surface a
// warning. Callers decide how strict to be.
//
// No external deps. Uses Node's built-in `crypto` and global `fetch`.
//
// Required env (any missing -> simulation mode):
//   GOOGLE_SERVICE_ACCOUNT_JSON        single-line service account JSON
//   GOOGLE_CALENDAR_ID_STUDIO_1
//   GOOGLE_CALENDAR_ID_STUDIO_2
//   GOOGLE_CALENDAR_ID_STUDIO_3
//   GOOGLE_CALENDAR_ID_LINCOLN_APARTMENT

import { createSign } from "node:crypto";
import type { BookingDto } from "@shared/schema";

export const SPACE_CALENDAR_ENV: Record<BookingDto["spaceId"], string> = {
  "studio-1": "GOOGLE_CALENDAR_ID_STUDIO_1",
  "studio-2": "GOOGLE_CALENDAR_ID_STUDIO_2",
  "studio-3": "GOOGLE_CALENDAR_ID_STUDIO_3",
  "lincoln-apartment": "GOOGLE_CALENDAR_ID_LINCOLN_APARTMENT",
};

const SPACE_LABELS: Record<BookingDto["spaceId"], string> = {
  "studio-1": "Studio 1",
  "studio-2": "Studio 2",
  "studio-3": "Studio 3",
  "lincoln-apartment": "Lincoln Apartment",
};

const ACTIVITY_LABELS: Record<BookingDto["activityId"], string> = {
  production: "Production",
  meeting: "Meeting",
  event: "Event",
  stay: "Monthly Stay",
};

const SCOPES = "https://www.googleapis.com/auth/calendar";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";

type ServiceAccount = {
  client_email: string;
  private_key: string;
  token_uri?: string;
};

let cachedServiceAccount: ServiceAccount | null | undefined;
let serviceAccountError: string | null = null;

export function parseServiceAccount(): ServiceAccount | null {
  if (cachedServiceAccount !== undefined) return cachedServiceAccount;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    cachedServiceAccount = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as ServiceAccount;
    if (!parsed.client_email || !parsed.private_key) {
      throw new Error("client_email or private_key missing");
    }
    // Some platforms strip newlines from envs. Restore them.
    parsed.private_key = parsed.private_key.replace(/\\n/g, "\n");
    cachedServiceAccount = parsed;
    serviceAccountError = null;
    return parsed;
  } catch (e) {
    serviceAccountError = e instanceof Error ? e.message : String(e);
    cachedServiceAccount = null;
    return null;
  }
}

export function getServiceAccountError() {
  // Force evaluation if not yet attempted.
  if (cachedServiceAccount === undefined) parseServiceAccount();
  return serviceAccountError;
}

// ----- Access token (cached) -----

let cachedToken: { token: string; expiresAt: number } | null = null;

function base64url(buf: Buffer | string) {
  const b = typeof buf === "string" ? Buffer.from(buf) : buf;
  return b
    .toString("base64")
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function mintAccessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claim = {
    iss: sa.client_email,
    scope: SCOPES,
    aud: sa.token_uri || TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${base64url(JSON.stringify(header))}.${base64url(
    JSON.stringify(claim)
  )}`;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  const signature = base64url(signer.sign(sa.private_key));
  const jwt = `${unsigned}.${signature}`;

  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: jwt,
  });

  const res = await fetch(sa.token_uri || TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`google token exchange failed: ${res.status} ${text}`);
  }
  const json = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: json.access_token,
    expiresAt: Date.now() + (json.expires_in - 300) * 1000, // 5-min safety
  };
  return json.access_token;
}

export async function getAccessToken(): Promise<string | null> {
  const sa = parseServiceAccount();
  if (!sa) return null;
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.token;
  }
  return mintAccessToken(sa);
}

// ----- Public API: per-space helpers -----

export function calendarIdForSpace(spaceId: BookingDto["spaceId"]) {
  return process.env[SPACE_CALENDAR_ENV[spaceId]] || null;
}

export function isCalendarLiveForSpace(spaceId: BookingDto["spaceId"]) {
  return Boolean(parseServiceAccount() && calendarIdForSpace(spaceId));
}

export type GoogleEventBusy = {
  id: string;
  spaceId: BookingDto["spaceId"];
  summary?: string;
  start: string; // ISO
  end: string; // ISO
};

/**
 * List events that fall in the [timeMin, timeMax] window for a given space.
 * Returns null if the integration is not configured for this space (simulation).
 * On error, returns { error } — caller decides whether to allow the booking.
 */
export async function listEventsForSpace(
  spaceId: BookingDto["spaceId"],
  timeMin: Date,
  timeMax: Date
): Promise<
  | { ok: true; events: GoogleEventBusy[] }
  | { ok: false; reason: "simulation" }
  | { ok: false; reason: "error"; error: string }
> {
  if (!isCalendarLiveForSpace(spaceId)) {
    return { ok: false, reason: "simulation" };
  }
  try {
    const token = await getAccessToken();
    if (!token) return { ok: false, reason: "simulation" };
    const calendarId = calendarIdForSpace(spaceId)!;

    // Page through all events in the window. Over a 12-month window a busy
    // studio (bookings + 2 buffer events each) can exceed a single 250-event
    // page; without following nextPageToken those extra busy slots would be
    // dropped and shown as free.
    const events: GoogleEventBusy[] = [];
    let pageToken: string | undefined;
    let pages = 0;
    do {
      const url = new URL(
        `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`
      );
      url.searchParams.set("timeMin", timeMin.toISOString());
      url.searchParams.set("timeMax", timeMax.toISOString());
      url.searchParams.set("singleEvents", "true");
      url.searchParams.set("orderBy", "startTime");
      url.searchParams.set("maxResults", "2500");
      if (pageToken) url.searchParams.set("pageToken", pageToken);

      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        return {
          ok: false,
          reason: "error",
          error: `list events ${res.status}: ${body}`,
        };
      }
      const json = (await res.json()) as {
        nextPageToken?: string;
        items?: Array<{
          id: string;
          summary?: string;
          status?: string;
          transparency?: string;
          start?: { dateTime?: string; date?: string };
          end?: { dateTime?: string; date?: string };
        }>;
      };
      for (const e of json.items ?? []) {
        // Skip cancelled and "free" (transparent) events — those don't block.
        if (e.status === "cancelled" || e.transparency === "transparent") continue;
        const startIso = e.start?.dateTime || dateOnlyToIso(e.start?.date, false);
        const endIso = e.end?.dateTime || dateOnlyToIso(e.end?.date, true);
        if (!startIso || !endIso) continue;
        events.push({ id: e.id, spaceId, summary: e.summary, start: startIso, end: endIso });
      }
      pageToken = json.nextPageToken;
    } while (pageToken && ++pages < 20); // hard cap so we never loop forever
    return { ok: true, events };
  } catch (e) {
    return {
      ok: false,
      reason: "error",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

function dateOnlyToIso(date: string | undefined, end: boolean): string {
  if (!date) return "";
  // All-day events use YYYY-MM-DD; treat as local midnight.
  const d = new Date(`${date}T00:00:00`);
  if (end) d.setDate(d.getDate());
  return d.toISOString();
}

/**
 * Build the JSON body Google Calendar expects for a booking event.
 * Confirmed events are opaque; tentative holds keep status: "tentative" so the
 * owner can see at a glance that payment hasn't landed.
 */
function eventBodyForBooking(
  booking: BookingDto,
  mode: "hold" | "confirmed"
) {
  const guest = `${booking.guest.firstName} ${booking.guest.lastName}`.trim();
  const space = SPACE_LABELS[booking.spaceId] ?? booking.spaceId;
  const activity = ACTIVITY_LABELS[booking.activityId] ?? booking.activityId;
  const prefix = mode === "hold" ? "[HOLD] " : "";
  return {
    summary: `${prefix}${space} \u2014 ${activity} (${guest})`,
    description: [
      `Studio Clyx booking ${booking.id} (${mode === "hold" ? "pending payment" : "confirmed"})`,
      ``,
      `Guest: ${guest}`,
      `Email: ${booking.guest.email}`,
      booking.guest.phone ? `Phone: ${booking.guest.phone}` : null,
      `Activity: ${activity}`,
      `Guests: ${booking.guestCount}`,
      booking.alcohol ? "Alcohol: yes" : null,
      // What the guest said they're doing — the fastest way to spot a booking
      // filed under the wrong activity (e.g. a party booked as a production).
      booking.activityNote ? `\nWhat they're planning:\n${booking.activityNote}\n` : null,
      booking.addons && booking.addons.length > 0
        ? `Add-ons: ${booking.addons
            .map((a) =>
              a.priceType === "flat"
                ? `${a.name} (flat)`
                : `${a.quantity}\u00d7 ${a.name}`
            )
            .join(", ")}`
        : null,
      `Source: ${booking.source}`,
    ]
      .filter(Boolean)
      .join("\n"),
    start: { dateTime: booking.start, timeZone: "America/New_York" },
    end: { dateTime: booking.end, timeZone: "America/New_York" },
    // Hold events stay tentative; confirmed events are opaque.
    status: mode === "hold" ? "tentative" : "confirmed",
    transparency: "opaque",
    extendedProperties: {
      private: {
        studioClyxBookingId: booking.id,
        studioClyxSource: booking.source ?? "internal",
        studioClyxMode: mode,
      },
    },
  } as const;
}

/**
 * Insert a tentative hold event when a new booking enters the system.
 * Live mode only; falls back to simulation otherwise. Returns the event id
 * + calendar id so callers can persist them.
 */
export async function insertHoldEventForBooking(
  booking: BookingDto
): Promise<
  | { ok: true; mode: "live"; eventId: string; calendarId: string; htmlLink?: string }
  | { ok: false; mode: "simulation"; reason: string }
  | { ok: false; mode: "live"; error: string }
> {
  if (!isCalendarLiveForSpace(booking.spaceId)) {
    const reason = !parseServiceAccount()
      ? "GOOGLE_SERVICE_ACCOUNT_JSON missing/invalid"
      : `${SPACE_CALENDAR_ENV[booking.spaceId]} not set`;
    return { ok: false, mode: "simulation", reason };
  }
  try {
    const token = await getAccessToken();
    if (!token)
      return { ok: false, mode: "simulation", reason: "Could not obtain access token" };
    const calendarId = calendarIdForSpace(booking.spaceId)!;
    const url = new URL(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`
    );
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(eventBodyForBooking(booking, "hold")),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, mode: "live", error: `insert hold ${res.status}: ${text}` };
    }
    const json = (await res.json()) as { id: string; htmlLink?: string };
    return {
      ok: true,
      mode: "live",
      eventId: json.id,
      calendarId,
      htmlLink: json.htmlLink,
    };
  } catch (e) {
    return { ok: false, mode: "live", error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Insert a generic timed event (e.g. a Giggster buffer block) on a space's
 * calendar. start/end are ISO strings (UTC ok). Tagged via summary + a private
 * extended property so it can be found and replaced later.
 */
export async function insertSimpleEvent(
  spaceId: BookingDto["spaceId"],
  summary: string,
  startIso: string,
  endIso: string,
  privateProps?: Record<string, string>
): Promise<
  | { ok: true; eventId: string }
  | { ok: false; reason?: string; error?: string }
> {
  if (!isCalendarLiveForSpace(spaceId)) {
    return { ok: false, reason: "calendar not configured for this space" };
  }
  try {
    const token = await getAccessToken();
    if (!token) return { ok: false, reason: "Could not obtain access token" };
    const calendarId = calendarIdForSpace(spaceId)!;
    const url = new URL(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`
    );
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        summary,
        start: { dateTime: startIso },
        end: { dateTime: endIso },
        transparency: "opaque",
        extendedProperties: { private: privateProps ?? {} },
      }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, error: `insert event ${res.status}: ${text}` };
    }
    const json = (await res.json()) as { id: string };
    return { ok: true, eventId: json.id };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Patch an existing Google Calendar event to mark it confirmed.
 * Used by the confirm flow so a single event transitions from tentative
 * (hold) to confirmed without leaving an extra event behind. If the event
 * id is unknown (e.g. older booking placed before this code shipped), the
 * caller should fall back to insertEventForBooking.
 */
export async function updateEventForBooking(
  booking: BookingDto,
  eventId: string,
  calendarId: string,
  mode: "hold" | "confirmed"
): Promise<
  | { ok: true; mode: "live"; eventId: string; htmlLink?: string }
  | { ok: false; mode: "simulation"; reason: string }
  | { ok: false; mode: "live"; error: string }
> {
  if (!parseServiceAccount()) {
    return {
      ok: false,
      mode: "simulation",
      reason: "GOOGLE_SERVICE_ACCOUNT_JSON missing/invalid",
    };
  }
  try {
    const token = await getAccessToken();
    if (!token)
      return { ok: false, mode: "simulation", reason: "Could not obtain access token" };
    const url = new URL(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
    );
    const res = await fetch(url, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(eventBodyForBooking(booking, mode)),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, mode: "live", error: `patch event ${res.status}: ${text}` };
    }
    const json = (await res.json()) as { id: string; htmlLink?: string };
    return { ok: true, mode: "live", eventId: json.id, htmlLink: json.htmlLink };
  } catch (e) {
    return { ok: false, mode: "live", error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Delete a Google Calendar event by id. Used when a hold expires, is rejected,
 * or released so the calendar matches the booking state.
 */
export async function deleteEvent(
  eventId: string,
  calendarId: string
): Promise<
  | { ok: true; mode: "live" }
  | { ok: false; mode: "simulation"; reason: string }
  | { ok: false; mode: "live"; error: string }
> {
  if (!parseServiceAccount()) {
    return {
      ok: false,
      mode: "simulation",
      reason: "GOOGLE_SERVICE_ACCOUNT_JSON missing/invalid",
    };
  }
  try {
    const token = await getAccessToken();
    if (!token)
      return { ok: false, mode: "simulation", reason: "Could not obtain access token" };
    const url = new URL(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`
    );
    const res = await fetch(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok && res.status !== 404 && res.status !== 410) {
      const text = await res.text().catch(() => "");
      return { ok: false, mode: "live", error: `delete event ${res.status}: ${text}` };
    }
    return { ok: true, mode: "live" };
  } catch (e) {
    return { ok: false, mode: "live", error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Insert an event on the space's calendar for a confirmed booking.
 */
export async function insertEventForBooking(
  booking: BookingDto
): Promise<
  | { ok: true; mode: "live"; eventId: string; htmlLink?: string }
  | { ok: false; mode: "simulation"; reason: string }
  | { ok: false; mode: "live"; error: string }
> {
  if (!isCalendarLiveForSpace(booking.spaceId)) {
    const reason = !parseServiceAccount()
      ? "GOOGLE_SERVICE_ACCOUNT_JSON missing/invalid"
      : `${SPACE_CALENDAR_ENV[booking.spaceId]} not set`;
    return { ok: false, mode: "simulation", reason };
  }
  try {
    const token = await getAccessToken();
    if (!token) {
      return {
        ok: false,
        mode: "simulation",
        reason: "Could not obtain access token",
      };
    }
    const calendarId = calendarIdForSpace(booking.spaceId)!;
    const url = new URL(
      `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`
    );

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(eventBodyForBooking(booking, "confirmed")),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return {
        ok: false,
        mode: "live",
        error: `insert event ${res.status}: ${text}`,
      };
    }
    const json = (await res.json()) as { id: string; htmlLink?: string };
    return {
      ok: true,
      mode: "live",
      eventId: json.id,
      htmlLink: json.htmlLink,
    };
  } catch (e) {
    return {
      ok: false,
      mode: "live",
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
