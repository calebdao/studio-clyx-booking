import { storage } from "./storage";
import { stayPricingSchema, type StayPricing } from "@shared/schema";

// ---------------------------------------------------------------------------
// Lincoln Apartment monthly-stay pricing: nightly rate + minimum nights,
// editable from admin with no redeploy. Stored in app_settings (key
// "lincoln_stay_pricing"), the same key-value pattern booking-instructions.ts
// uses for entry instructions.
//
// This is configuration only. There is not yet a guest-facing "book a stay"
// flow that reads it — no date-range picker, no stay-specific cancellation
// policy, no identity verification step. Those are separate, larger pieces
// still to be designed. This module exists so the rate can be set and
// iterated on ahead of that, not because anything live depends on it yet.
// ---------------------------------------------------------------------------

const SETTING_KEY = "lincoln_stay_pricing";

const DEFAULT_PRICING: StayPricing = {
  nightlyRate: 150,
  minNights: 30,
};

export function getStayPricing(): StayPricing {
  const raw = storage.getSetting(SETTING_KEY);
  if (!raw) return DEFAULT_PRICING;
  try {
    const parsed = stayPricingSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PRICING;
  } catch {
    return DEFAULT_PRICING;
  }
}

export function saveStayPricing(input: StayPricing): void {
  storage.setSetting(SETTING_KEY, JSON.stringify(input));
}
