import type { BookingDto } from "@shared/schema";

export type StudioKey = BookingDto["spaceId"];

// ---------------------------------------------------------------------------
// Work out which studio a marketplace email is about.
//
// One implementation, shared by the Peerspace entry-instructions flow and the
// Giggster buffer flow. Both previously had their own copy that matched ONLY
// roman numerals ("Studio Clyx II"), while the actual Peerspace listings are
// titled with Arabic digits:
//
//   "STUDIO CLYX 2 / Natural Light Loft with Modern Furniture"
//
// so detection returned null and nothing happened — no entry instructions for
// the guest, and no setup/teardown buffers on the calendar.
//
// Order matters. The most explicit, least ambiguous signals come first:
//   1. an explicit studio number (digit or roman numeral)
//   2. the unit number, which is unique per studio (#321, #118)
//   3. Lincoln Apartment's own identifiers
//   4. legacy listing-name phrases, kept so older email formats still resolve
//
// Returning null is safe by design: callers flag the booking for a human rather
// than guessing, because guessing means emailing someone the wrong door code.
// ---------------------------------------------------------------------------

const ROMAN: Record<string, StudioKey> = {
  i: "studio-1",
  ii: "studio-2",
  iii: "studio-3",
};

const DIGIT: Record<string, StudioKey> = {
  "1": "studio-1",
  "2": "studio-2",
  "3": "studio-3",
};

export function detectStudioFromText(text: string): StudioKey | null {
  if (!text) return null;

  // 1. "STUDIO CLYX 2", "Studio Clyx II", "studio clyx #3", "StudioClyx2".
  //    `i{1,3}` is greedy, so "III" is consumed whole rather than matching "I"
  //    and leaving "II" behind.
  const explicit = text.match(
    /studio\s*clyx\s*(?:#|no\.?|number)?\s*(i{1,3}|[123])\b/i
  );
  if (explicit) {
    const token = explicit[1].toLowerCase();
    const hit = DIGIT[token] ?? ROMAN[token];
    if (hit) return hit;
  }

  // Also catch a bare "Studio 2" / "Studio #2" when the brand name isn't
  // adjacent — common in email subject lines and calendar titles. Deliberately
  // NOT matched for roman numerals here, since a lone "Studio I" is too easy to
  // confuse with ordinary prose.
  const bare = text.match(/\bstudio\s*(?:#|no\.?)?\s*([123])\b/i);
  if (bare) {
    const hit = DIGIT[bare[1]];
    if (hit) return hit;
  }

  // 2. Unit numbers — unambiguous when the address is present.
  if (/#\s*321\b/.test(text) || /\bunit\s*#?\s*321\b/i.test(text))
    return "studio-1";
  if (/#\s*118\b/.test(text) || /\bunit\s*#?\s*118\b/i.test(text))
    return "studio-2";

  // 3. Lincoln Apartment.
  if (/lincoln\s+place/i.test(text)) return "lincoln-apartment";
  if (/mid[\s-]?century\s+modern\s+apartment/i.test(text))
    return "lincoln-apartment";
  if (/cosy\s+mid[\s-]?century/i.test(text)) return "lincoln-apartment";

  // 4. Legacy listing-name phrases. Specific enough not to collide with the
  //    current titles — "natural light minimalist loft" requires the word
  //    "minimalist", which the live Studio 2 title ("Natural Light Loft with
  //    Modern Furniture") does not contain.
  const lc = text.toLowerCase();
  if (lc.includes("natural light minimalist loft")) return "studio-1";
  if (lc.includes("designer minimalist loft")) return "studio-2";
  if (lc.includes("sunlit photo")) return "studio-3";

  return null;
}
