import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import {
  evaluatePromo,
  promoIsActive,
  PROMO_CODE,
  ADDON_CATEGORIES,
  ADDON_CATEGORY_LABELS,
} from "@shared/schema";
import {
  ACTIVITIES,
  ACTIVITY_NOTE_MAX,
  requiresApprovalForWindow,
  STANDARD_HOURS_LABEL,
  ACTIVITY_NOTE_MIN,
  ActivityId,
  AddOnCatalogItem,
  Booking,
  bookingIncludesNightHours,
  computePriceBreakdown,
  fmtDayLong,
  fmtMoney,
  fmtTime12,
  GUEST_MAX,
  GUEST_MIN,
  HOLD_DURATION_MINUTES,
  MIN_DURATION_HOURS,
  PaymentMethod,
  PriceBreakdown,
  SelectedAddOn,
  selectedFromCatalog,
  SpaceId,
  SPACES,
  ZELLE_RECIPIENT,
} from "@/lib/booking-data";
import { Scheduler } from "@/components/scheduler";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Copy, Check, ArrowRight, Mail, Phone, User, Tag, MapPin, Minus, Plus, Users, Wine, ShoppingBag, CreditCard, Banknote, Moon, ChevronDown, ChevronUp } from "lucide-react";
import {
  fetchStripeIntentForBooking,
  useBookings,
  usePublicAddOns,
  useStripeConfig,
  type StripeIntentResult,
} from "@/lib/booking-store";
import { StripePaymentBlock } from "@/components/stripe-payment";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";
import {
  CANCELLATION_CONTACT_LINE,
  CANCELLATION_POLICY_ACKNOWLEDGEMENT,
  CANCELLATION_POLICY_ITEMS,
  CANCELLATION_POLICY_TITLE,
} from "@shared/cancellation-policy";

export default function BookPage() {
  const { bookings, createHoldAsync, createHoldPending, now } = useBookings();
  const { toast } = useToast();
  const { data: addOnCatalog } = usePublicAddOns();
  const { data: stripeConfig } = useStripeConfig();

  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [emailTouched, setEmailTouched] = useState(false);
  const [firstTouched, setFirstTouched] = useState(false);
  const [lastTouched, setLastTouched] = useState(false);
  const [phoneTouched, setPhoneTouched] = useState(false);
  // Set when the guest tries to Book Now with something missing, so every
  // required field surfaces its error at once (not just the ones they touched).
  const [attemptedBook, setAttemptedBook] = useState(false);

  const [spaceId, setSpaceId] = useState<SpaceId>("studio-1");
  const [activityId, setActivityId] = useState<ActivityId>("production");
  const [selection, setSelection] = useState<{ start: Date; end: Date } | null>(null);

  const [guestCount, setGuestCount] = useState<number>(1);
  const [activityNote, setActivityNote] = useState("");
  const [activityNoteTouched, setActivityNoteTouched] = useState(false);
  const [alcohol, setAlcohol] = useState<boolean>(false);
  // selected add-ons keyed by catalog id → quantity
  const [addonQty, setAddonQty] = useState<Record<string, number>>({});
  const [addonCategory, setAddonCategory] = useState<string>("all");
  // The catalog runs to ~74 image cards. Left open it stacks thousands of
  // pixels of equipment between a phone guest and the Book now button, which
  // most guests don't want at all — so it starts collapsed behind one tap.
  const [addonsOpen, setAddonsOpen] = useState(false);
  // Add-on whose full details are shown in a popup (null = closed).
  const [addonDetails, setAddonDetails] = useState<AddOnCatalogItem | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>("zelle");
  const [promoOpen, setPromoOpen] = useState(false);
  const [promoInput, setPromoInput] = useState("");
  const [appliedPromo, setAppliedPromo] = useState<string | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [heldBooking, setHeldBooking] = useState<Booking | null>(null);
  const [heldBreakdown, setHeldBreakdown] = useState<PriceBreakdown | null>(null);
  const [stripeIntent, setStripeIntent] = useState<StripeIntentResult | null>(null);
  const [stripeError, setStripeError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [policyAccepted, setPolicyAccepted] = useState(false);

  const space = useMemo(() => SPACES.find((s) => s.id === spaceId)!, [spaceId]);
  const activity = useMemo(() => ACTIVITIES.find((a) => a.id === activityId)!, [activityId]);

  const slots = selection
    ? Math.round((selection.end.getTime() - selection.start.getTime()) / (30 * 60 * 1000))
    : 0;
  const hours = slots * 0.5;
  const isComplete = !!selection && slots > 0;
  const isChoosingEnd = !!selection && slots === 0;

  const selectedAddOns = useMemo<SelectedAddOn[]>(() => {
    if (!addOnCatalog) return [];
    const list: SelectedAddOn[] = [];
    for (const item of addOnCatalog) {
      const q = addonQty[item.id] ?? 0;
      if (q > 0) list.push(selectedFromCatalog(item, q));
    }
    return list;
  }, [addOnCatalog, addonQty]);

  // Evaluate the applied promo against the selected session for a status message.
  // `hours` is included so a minHours-gated code (e.g. FREEHOUR) shows "needs a
  // 3+ hour booking" live, while the guest is still picking a time, rather than
  // only at submit.
  const promoEval = useMemo(
    () =>
      appliedPromo && selection
        ? evaluatePromo(appliedPromo, selection.start.toISOString(), activityId, hours)
        : null,
    [appliedPromo, selection, activityId, hours]
  );

  // Single-use is per-customer (by email), so the live check needs the email
  // the guest has typed — this is the one thing promoEval above cannot know on
  // its own. Only queried once a plausible email exists and the local rules
  // already say the code would apply, so this never fires for an invalid code,
  // an out-of-window code, or before there's an email to check.
  const emailLooksValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const { data: promoRedemption } = useQuery({
    queryKey: ["promo-redeemed", appliedPromo, email.trim().toLowerCase()],
    queryFn: () =>
      apiRequest(
        "GET",
        `/api/promos/${encodeURIComponent(appliedPromo!)}/redeemed?email=${encodeURIComponent(
          email.trim()
        )}`
      ).then((r) => r.json() as Promise<{ singleUse: boolean; redeemed: boolean }>),
    enabled: !!appliedPromo && !!promoEval?.applied && emailLooksValid,
    staleTime: 10_000,
  });
  const promoAlreadyRedeemed = !!promoEval?.applied && !!promoRedemption?.redeemed;

  // Outside standard hours this isn't an instant booking — it's a request the
  // operator accepts or declines, and no money moves until they do. Mirrors the
  // server's own check, which is authoritative.

  const breakdown = useMemo<PriceBreakdown | null>(() => {
    if (!isComplete) return null;
    return computePriceBreakdown({
      activity,
      slots,
      guestCount,
      alcohol,
      activityId,
      addons: selectedAddOns,
      paymentMethod,
      // Drop the code locally once we know it's already been redeemed, so the
      // displayed total matches what the server will actually charge — the
      // server silently drops an invalid/used code the same way, and showing a
      // discount here that won't be honored would mean the guest sees one price
      // and pays another.
      promoCode: promoAlreadyRedeemed ? null : appliedPromo,
      startIso: selection?.start.toISOString() ?? null,
    });
  }, [
    isComplete,
    activity,
    slots,
    guestCount,
    alcohol,
    activityId,
    selectedAddOns,
    promoAlreadyRedeemed,
    paymentMethod,
    appliedPromo,
    selection,
  ]);

  // "lighting · camera & video · grip" — the three biggest categories, shown on
  // the collapsed add-ons row so guests know what's behind it without opening it.
  const addonCategoryHint = useMemo(() => {
    if (!addOnCatalog || addOnCatalog.length === 0) return "";
    const counts = new Map<string, number>();
    for (const item of addOnCatalog) {
      const key = item.category ?? "other";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(
        ([key]) =>
          ADDON_CATEGORY_LABELS[key as keyof typeof ADDON_CATEGORY_LABELS] ??
          "Other"
      )
      .join(" · ")
      .toLowerCase();
  }, [addOnCatalog]);

  const isRequest = useMemo(
    () =>
      isComplete && selection
        ? requiresApprovalForWindow(
            selection.start.toISOString(),
            selection.end.toISOString()
          )
        : false,
    [isComplete, selection]
  );

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  // Phone is now required: need at least 7 digits (ignores spaces/dashes/parens).
  const phoneValid = phone.replace(/\D/g, "").length >= 7;
  const guestValid = !!(first.trim() && last.trim() && emailValid && phoneValid);
  const guestCountValid = Number.isInteger(guestCount) && guestCount >= GUEST_MIN && guestCount <= GUEST_MAX;
  // "What are you planning?" — mirrors the server's createHoldSchema bounds.
  const activityNoteLength = activityNote.trim().length;
  const activityNoteValid =
    activityNoteLength >= ACTIVITY_NOTE_MIN && activityNoteLength <= ACTIVITY_NOTE_MAX;

  // Per-field error text: shown once the guest has touched a field or tried to book.
  const firstError =
    (firstTouched || attemptedBook) && !first.trim() ? "First name is required." : undefined;
  const lastError =
    (lastTouched || attemptedBook) && !last.trim() ? "Last name is required." : undefined;
  const emailError =
    (emailTouched || attemptedBook) && !email.trim()
      ? "Email is required."
      : (emailTouched || attemptedBook) && !emailValid
      ? "Use a valid email."
      : undefined;
  const phoneError =
    (phoneTouched || attemptedBook) && !phone.trim()
      ? "Phone number is required."
      : (phoneTouched || attemptedBook) && !phoneValid
      ? "Enter a valid phone number."
      : undefined;
  const activityNoteError =
    (activityNoteTouched || attemptedBook) && activityNoteLength === 0
      ? "Please tell us what you're planning."
      : (activityNoteTouched || attemptedBook) && activityNoteLength < ACTIVITY_NOTE_MIN
      ? `A little more detail, please — at least ${ACTIVITY_NOTE_MIN} characters.`
      : activityNoteLength > ACTIVITY_NOTE_MAX
      ? `Please keep this under ${ACTIVITY_NOTE_MAX} characters.`
      : undefined;

  // Summary of what's still missing, shown as a warning right by the Book now
  // button so the guest doesn't have to scroll up to find the offending field.
  const missingRequired: string[] = [];
  if (!first.trim()) missingRequired.push("First name");
  if (!last.trim()) missingRequired.push("Last name");
  if (!emailValid) missingRequired.push(email.trim() ? "A valid email" : "Email");
  if (!phoneValid) missingRequired.push(phone.trim() ? "A valid phone number" : "Phone number");
  if (!guestCountValid) missingRequired.push("Guest count");
  if (!activityNoteValid) missingRequired.push("What you're planning");

  function setAddonQuantity(item: AddOnCatalogItem, qty: number) {
    setAddonQty((prev) => {
      const next = { ...prev };
      const clamped = Math.max(0, Math.min(qty, item.quantityAvailable ?? 99));
      if (clamped === 0) delete next[item.id];
      else next[item.id] = clamped;
      return next;
    });
  }

  async function handleBookNow() {
    // Surface every missing required field (red * + inline message) if they try
    // to book with something incomplete.
    if (!guestValid || !guestCountValid || !activityNoteValid) {
      setAttemptedBook(true);
      return;
    }
    if (!isComplete || !selection || !policyAccepted || createHoldPending) return;
    try {
      const b = await createHoldAsync({
        spaceId,
        activityId,
        start: selection.start.toISOString(),
        end: selection.end.toISOString(),
        guest: {
          firstName: first.trim(),
          lastName: last.trim(),
          email: email.trim(),
          phone: phone.trim() || undefined,
        },
        guestCount,
        activityNote: activityNote.trim(),
        alcohol,
        addons: selectedAddOns.map((a) => ({ addOnId: a.addOnId, quantity: a.quantity })),
        paymentMethod,
        promoCode: appliedPromo ?? undefined,
      });
      setHeldBooking(b);
      setHeldBreakdown(breakdown);
      setStripeError(null);
      // The server now returns the Stripe PaymentIntent data inline on the
      // booking response when paymentMethod === "card" (no separate fetch
      // needed, no booking row created). Just unwrap it.
      setStripeIntent(b._stripe ?? null);
      setConfirmOpen(true);
      setSelection(null);

      if (paymentMethod === "card" && !b._stripe) {
        setStripeError(
          "Could not start card payment. Please refresh and try again, or pick Zelle."
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not place hold.";
      toast({
        title: "Could not place hold",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  function copyZelle() {
    navigator.clipboard?.writeText(ZELLE_RECIPIENT).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  // hold expiry countdown
  const holdRemaining = heldBooking?.holdExpiresAt
    ? Math.max(0, heldBooking.holdExpiresAt - now.getTime())
    : 0;
  const mm = Math.floor(holdRemaining / 60000);
  const ss = Math.floor((holdRemaining % 60000) / 1000);

  return (
    <div className="max-w-[1280px] mx-auto px-5 lg:px-8 py-8 lg:py-12">
      {/* Hero / intro */}
      <div className="mb-8 lg:mb-10">
        <div className="text-eyebrow mb-3" data-testid="text-eyebrow">
          Reservations · Studio Clyx · NYC
        </div>
        <h1 className="text-xl lg:text-[1.875rem] font-semibold leading-[1.15] tracking-tight max-w-2xl">
          Reserve a space.
          <span className="text-muted-foreground"> Pick your room, pick your hours.</span>
        </h1>
        <p className="mt-3 text-sm text-muted-foreground max-w-xl">
          Open 24/7. Two-hour minimum. Bookings up to twelve months out, with a seven-hour lead time.
          Confirmation by Zelle.
        </p>
      </div>

      {/* Independence Day Week promo banner — auto-hides after the window ends */}
      {promoIsActive() && (
        <div
          className="mb-8 lg:mb-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-lg border border-primary/30 bg-primary/5 px-4 py-3"
          data-testid="banner-promo"
        >
          <div className="text-sm leading-relaxed">
            <span className="mr-1.5">🎆</span>
            <span className="font-semibold">Independence Day Week — 15% off</span>
            <span className="text-muted-foreground">
              {" "}the room rate on sessions Jun 29–Jul 5, 2026. Use code{" "}
            </span>
            <span className="font-mono font-semibold tracking-wide">{PROMO_CODE}</span>
            <span className="text-muted-foreground">.</span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 self-start sm:self-auto"
            onClick={() => {
              setPromoOpen(true);
              setPromoInput(PROMO_CODE);
              setAppliedPromo(PROMO_CODE);
            }}
            data-testid="button-apply-promo-banner"
          >
            Apply code
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 lg:gap-8 items-start">
        {/* LEFT: form + scheduler */}
        <div className="space-y-6">
          {/* Guest form */}
          <Section title="Guest" eyebrow="01">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="First name" required error={firstError}>
                <Input
                  value={first}
                  onChange={(e) => setFirst(e.target.value)}
                  onBlur={() => setFirstTouched(true)}
                  placeholder="Alex"
                  aria-invalid={!!firstError}
                  className={firstError ? "border-destructive" : undefined}
                  data-testid="input-first-name"
                />
              </Field>
              <Field label="Last name" required error={lastError}>
                <Input
                  value={last}
                  onChange={(e) => setLast(e.target.value)}
                  onBlur={() => setLastTouched(true)}
                  placeholder="Morales"
                  aria-invalid={!!lastError}
                  className={lastError ? "border-destructive" : undefined}
                  data-testid="input-last-name"
                />
              </Field>
              <Field label="Email" required error={emailError}>
                <Input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  onBlur={() => setEmailTouched(true)}
                  placeholder="alex@studio.com"
                  aria-invalid={!!emailError}
                  className={emailError ? "border-destructive" : undefined}
                  data-testid="input-email"
                />
              </Field>
              <Field label="Phone" required error={phoneError}>
                <Input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onBlur={() => setPhoneTouched(true)}
                  placeholder="(212) 555-0181"
                  aria-invalid={!!phoneError}
                  className={phoneError ? "border-destructive" : undefined}
                  data-testid="input-phone"
                />
              </Field>
            </div>
          </Section>

          {/* Space picker */}
          <Section title="Space" eyebrow="02">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {SPACES.map((s) => {
                const active = s.id === spaceId;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => {
                      setSpaceId(s.id);
                      setSelection(null);
                    }}
                    data-testid={`button-space-${s.id}`}
                    className={cn(
                      "relative text-left rounded-md border overflow-hidden transition group",
                      "hover-elevate active-elevate-2",
                      active
                        ? "border-primary bg-primary/5"
                        : "border-card-border bg-card"
                    )}
                  >
                    {/* Studio photo (or a colored fallback until one is set) so
                        guests recognize which room they're booking. */}
                    <div className="relative aspect-[16/9] w-full overflow-hidden bg-muted">
                      {s.image ? (
                        <img
                          src={s.image}
                          alt={`${s.name} studio`}
                          loading="lazy"
                          className="absolute inset-0 h-full w-full object-cover"
                        />
                      ) : (
                        <div
                          className="absolute inset-0 flex items-center justify-center"
                          style={{ background: s.hex }}
                          aria-hidden
                        >
                          <span className="text-lg font-semibold tracking-tight text-white/90">
                            {s.shortName}
                          </span>
                        </div>
                      )}
                      {active && (
                        <span className="absolute top-2 right-2 rounded bg-primary px-1.5 py-0.5 text-eyebrow text-primary-foreground shadow-sm">
                          Selected
                        </span>
                      )}
                    </div>
                    <div className="p-4">
                      <div className="flex items-center gap-2">
                        <span
                          className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                          style={{ background: s.hex }}
                          aria-hidden
                        />
                        <span className="font-medium tracking-tight">{s.name}</span>
                      </div>
                      <p className="mt-1.5 text-xs text-muted-foreground leading-relaxed">
                        {s.description}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          </Section>

          {/* Activity */}
          <Section title="Activity" eyebrow="03">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {ACTIVITIES.map((a) => {
                const active = a.id === activityId;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setActivityId(a.id)}
                    data-testid={`button-activity-${a.id}`}
                    className={cn(
                      "rounded-md border p-3.5 text-left transition",
                      "hover-elevate active-elevate-2",
                      active
                        ? "border-primary bg-primary/5"
                        : "border-card-border bg-card"
                    )}
                  >
                    <div className="flex items-baseline justify-between">
                      <span className="font-medium">{a.name}</span>
                      <span className="font-mono text-sm text-foreground">
                        ${a.rate}
                        <span className="text-muted-foreground text-xs">/hr</span>
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-muted-foreground">{a.description}</p>
                  </button>
                );
              })}
            </div>
          </Section>

          {/* Scheduler */}
          <Section
            title="Time"
            eyebrow="04"
            note={
              !selection
                ? "Click a start time. Then click the last half-hour you want."
                : isChoosingEnd
                ? "Now click the last half-hour you want — we'll enforce the 2-hour minimum."
                : `Click anywhere to start over. Minimum ${MIN_DURATION_HOURS} hours.`
            }
          >
            <Scheduler
              space={space}
              activity={activity}
              bookings={bookings}
              selection={selection}
              onSelectionChange={setSelection}
            />
          </Section>

          {/* Guest count + alcohol */}
          <Section
            title="Guests & details"
            eyebrow="05"
            note="Guest tier and an alcohol consumption fee apply."
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field
                label="Number of guests"
                required
                hint={`1–${GUEST_MAX} max`}
                error={
                  !guestCountValid
                    ? `Enter a number between ${GUEST_MIN} and ${GUEST_MAX}.`
                    : undefined
                }
              >
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-9 w-9"
                    onClick={() => setGuestCount((c) => Math.max(GUEST_MIN, c - 1))}
                    disabled={guestCount <= GUEST_MIN}
                    data-testid="button-guest-decrement"
                    aria-label="Decrease guests"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </Button>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={GUEST_MIN}
                    max={GUEST_MAX}
                    value={guestCount}
                    onChange={(e) => {
                      const n = parseInt(e.target.value || "1", 10);
                      if (Number.isFinite(n)) {
                        setGuestCount(Math.max(GUEST_MIN, Math.min(GUEST_MAX, n)));
                      }
                    }}
                    className="text-center font-mono w-20"
                    data-testid="input-guest-count"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-9 w-9"
                    onClick={() => setGuestCount((c) => Math.min(GUEST_MAX, c + 1))}
                    disabled={guestCount >= GUEST_MAX}
                    data-testid="button-guest-increment"
                    aria-label="Increase guests"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </Button>
                  <span className="ml-1 text-[11px] text-muted-foreground">
                    {guestCount <= 15
                      ? "no surcharge"
                      : guestCount <= 25
                      ? "+$10/hr"
                      : "+$20/hr"}
                  </span>
                </div>
              </Field>

              <Field label="Alcohol" hint="Adds a $50 fee">
                <label className="flex items-center gap-2.5 rounded-md border border-card-border bg-card px-3 h-9 text-sm cursor-pointer hover-elevate">
                  <input
                    type="checkbox"
                    checked={alcohol}
                    onChange={(e) => setAlcohol(e.target.checked)}
                    className="h-4 w-4 accent-primary"
                    data-testid="checkbox-alcohol"
                  />
                  <Wine className="w-3.5 h-3.5 text-muted-foreground" />
                  <span>Alcohol will be consumed.</span>
                </label>
              </Field>
            </div>

            {/* What are you planning? Required free text. Catches bookings filed
                under the wrong activity and tells us how to prep the room. */}
            <div className="mt-4">
              <Field
                label="What are you planning?"
                required
                error={activityNoteError}
              >
                <Textarea
                  value={activityNote}
                  onChange={(e) => setActivityNote(e.target.value)}
                  onBlur={() => setActivityNoteTouched(true)}
                  rows={3}
                  maxLength={ACTIVITY_NOTE_MAX}
                  placeholder="e.g. Brand photoshoot for a skincare line — 6 crew, one stylist, ring lights and a small backdrop. No catering, no music."
                  aria-invalid={!!activityNoteError}
                  className={cn(
                    "resize-y min-h-[76px]",
                    activityNoteError ? "border-destructive" : undefined
                  )}
                  data-testid="input-activity-note"
                />
              </Field>
              <div className="mt-1.5 flex items-start justify-between gap-3">
                <p className="text-[11px] text-muted-foreground leading-relaxed">
                  Tell us the type of activity, how many people, and anything you're
                  bringing in — equipment, catering, music. This helps us confirm the
                  right rate and have the space ready for you.
                </p>
                {/* Under the minimum, count down to it — that's the gate the
                    guest is actually trying to clear. Only switch to the max
                    counter once they're past it. */}
                <span
                  className={cn(
                    "shrink-0 font-mono text-[11px] tabular-nums",
                    activityNoteLength > ACTIVITY_NOTE_MAX - 50
                      ? "text-destructive"
                      : "text-muted-foreground"
                  )}
                >
                  {activityNoteLength < ACTIVITY_NOTE_MIN
                    ? `${ACTIVITY_NOTE_MIN - activityNoteLength} more`
                    : `${activityNoteLength}/${ACTIVITY_NOTE_MAX}`}
                </span>
              </div>
            </div>
          </Section>

          {/* Add-ons */}
          <Section
            title="Add-ons"
            eyebrow="06"
            note="Optional rentals to enhance your space."
          >
            {!addOnCatalog ? (
              <div className="text-xs text-muted-foreground">Loading add-ons…</div>
            ) : addOnCatalog.length === 0 ? (
              <div className="text-xs text-muted-foreground">No add-ons available right now.</div>
            ) : !addonsOpen ? (
              /* Collapsed: a one-tap entry point, plus whatever is already
                 selected so it stays visible without the catalog being open. */
              <div className="space-y-2.5">
                {selectedAddOns.length > 0 && (
                  <div className="rounded-md border border-primary/30 bg-primary/5 px-3.5 py-3">
                    <div className="text-eyebrow text-primary mb-1.5">
                      {selectedAddOns.length} added
                    </div>
                    <ul className="space-y-1">
                      {selectedAddOns.map((a) => (
                        <li
                          key={a.addOnId}
                          className="flex items-baseline justify-between gap-3 text-xs"
                        >
                          <span className="truncate">
                            {a.priceType === "flat"
                              ? a.name
                              : `${a.quantity} × ${a.name}`}
                          </span>
                          <span className="shrink-0 font-mono tabular-nums">
                            {fmtMoney(a.lineTotal)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setAddonsOpen(true)}
                  data-testid="button-addons-open"
                  className="w-full flex items-center justify-between gap-3 rounded-md border border-card-border bg-card px-3.5 py-3 text-left transition hover-elevate active-elevate-2"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-medium tracking-tight">
                      {selectedAddOns.length > 0
                        ? "Edit add-ons"
                        : "Browse add-ons"}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {addOnCatalog.length} item
                      {addOnCatalog.length === 1 ? "" : "s"}
                      {addonCategoryHint ? ` · ${addonCategoryHint}` : ""}
                    </div>
                  </div>
                  <ChevronDown className="w-4 h-4 shrink-0 text-muted-foreground" />
                </button>
              </div>
            ) : (
              <>
                {/* Category tabs — only show categories that actually have items */}
                {(() => {
                  const present = ADDON_CATEGORIES.filter((c) =>
                    addOnCatalog.some((i) => i.category === c)
                  );
                  const hasUncat = addOnCatalog.some((i) => !i.category);
                  // Only render tabs if items span more than one bucket.
                  if (present.length + (hasUncat ? 1 : 0) <= 1) return null;
                  const tabs: { key: string; label: string }[] = [
                    { key: "all", label: "All" },
                    ...present.map((c) => ({ key: c, label: ADDON_CATEGORY_LABELS[c] })),
                    ...(hasUncat ? [{ key: "other", label: "Other" }] : []),
                  ];
                  return (
                    <div className="mb-3 flex flex-wrap gap-1.5">
                      {tabs.map((t) => (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => setAddonCategory(t.key)}
                          data-testid={`tab-addon-category-${t.key}`}
                          className={cn(
                            "rounded-md border px-2.5 py-1 text-xs font-medium transition",
                            addonCategory === t.key
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-card-border bg-card text-muted-foreground hover:text-foreground"
                          )}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>
                  );
                })()}
                {/* Two columns even on phones — at this catalog size a single
                    column is thousands of pixels tall on its own. */}
                <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
                  {addOnCatalog
                    .filter((item) =>
                      addonCategory === "all"
                        ? true
                        : addonCategory === "other"
                        ? !item.category
                        : item.category === addonCategory
                    )
                    .slice()
                    .sort((a, b) =>
                      a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
                    )
                    .map((item) => {
                  const qty = addonQty[item.id] ?? 0;
                  const selected = qty > 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setAddonDetails(item)}
                      data-testid={`card-addon-${item.id}`}
                      className={cn(
                        "flex gap-3 rounded-md border p-3 text-left transition outline-none",
                        "hover:border-primary/60 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-primary/40",
                        selected
                          ? "border-primary bg-primary/5"
                          : "border-card-border bg-card"
                      )}
                    >
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt=""
                          className="w-12 h-12 sm:w-16 sm:h-16 rounded-sm object-cover flex-shrink-0"
                          loading="lazy"
                        />
                      ) : (
                        <div className="w-12 h-12 sm:w-16 sm:h-16 rounded-sm bg-muted flex items-center justify-center flex-shrink-0">
                          <ShoppingBag className="w-4 h-4 text-muted-foreground" />
                        </div>
                      )}
                      <div className="flex-1 min-w-0">
                        {/* Stacked in the narrow mobile column; side-by-side
                            once there's room for both on one line. */}
                        <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between sm:gap-2">
                          <div className="font-medium text-sm tracking-tight line-clamp-2 sm:truncate min-w-0">
                            {item.name}
                          </div>
                          <div className="font-mono text-xs whitespace-nowrap">
                            ${item.price.toFixed(2)}
                            <span className="text-muted-foreground">
                              {item.priceType === "per_item" ? "/ea" : " flat"}
                            </span>
                          </div>
                        </div>
                        {item.description && (
                          <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug line-clamp-2">
                            {item.description}
                          </p>
                        )}
                        <div className="mt-2 text-[11px] font-medium">
                          {selected ? (
                            <span className="inline-flex items-center gap-1 text-primary">
                              <Check className="w-3 h-3" />
                              {item.priceType === "per_item" ? `Added · ${qty}` : "Added"}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">Tap to view &amp; add</span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                    })}
                </div>
                <button
                  type="button"
                  onClick={() => setAddonsOpen(false)}
                  data-testid="button-addons-close"
                  className="mt-3 w-full flex items-center justify-center gap-1.5 rounded-md border border-card-border bg-card px-3 py-2 text-xs font-medium text-muted-foreground transition hover-elevate active-elevate-2"
                >
                  <ChevronUp className="w-3.5 h-3.5" />
                  Hide add-ons
                </button>
              </>
            )}
          </Section>
        </div>

        {/* RIGHT: sticky summary */}
        <aside className="lg:sticky lg:top-6">
          <div className="bg-card border border-card-border rounded-md overflow-hidden">
            <div className="px-5 py-4 border-b border-card-border flex items-center justify-between">
              <div className="text-eyebrow">Reservation</div>
              <span className="font-mono text-[10px] text-muted-foreground">
                ID · pending
              </span>
            </div>
            <dl className="divide-y divide-card-border text-sm">
              <SummaryRow icon={<MapPin className="w-3.5 h-3.5" />} label="Space" value={space.name} />
              <SummaryRow icon={<Tag className="w-3.5 h-3.5" />} label="Activity" value={`${activity.name} · $${activity.rate}/hr`} />
              <SummaryRow
                icon={<User className="w-3.5 h-3.5" />}
                label="Guest"
                value={guestValid ? `${first} ${last}` : <span className="text-muted-foreground">—</span>}
              />
              <SummaryRow
                icon={<Mail className="w-3.5 h-3.5" />}
                label="Email"
                value={emailValid ? email : <span className="text-muted-foreground">—</span>}
              />
              {phone && <SummaryRow icon={<Phone className="w-3.5 h-3.5" />} label="Phone" value={phone} />}
              <SummaryRow
                icon={<Users className="w-3.5 h-3.5" />}
                label="Guests"
                value={`${guestCount} ${guestCount === 1 ? "guest" : "guests"}`}
              />
              <SummaryRow
                icon={<Wine className="w-3.5 h-3.5" />}
                label="Alcohol"
                value={alcohol ? "Yes (+$50)" : <span className="text-muted-foreground">No</span>}
              />
              {selectedAddOns.length > 0 && (
                <SummaryRow
                  icon={<ShoppingBag className="w-3.5 h-3.5" />}
                  label="Add-ons"
                  value={
                    <span className="text-xs">
                      {selectedAddOns.length} item{selectedAddOns.length === 1 ? "" : "s"}
                    </span>
                  }
                />
              )}

              <div className="px-5 py-4">
                <div className="text-eyebrow mb-2">When</div>
                {isComplete ? (
                  <div className="space-y-1">
                    <div className="font-medium tracking-tight" data-testid="text-selection-day">
                      {fmtDayLong(selection!.start)}
                    </div>
                    <div className="font-mono text-sm tabular-nums" data-testid="text-selection-time">
                      {fmtTime12(selection!.start)} → {fmtTime12(selection!.end)}
                    </div>
                    <div className="text-xs text-muted-foreground font-mono">
                      {hours} hr · {slots} half-hour slots
                    </div>
                    {bookingIncludesNightHours(selection!.start, selection!.end) && (
                      <div
                        className="mt-2 flex items-start gap-1.5 rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed"
                        data-testid="notice-night-booking"
                      >
                        <Moon className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-600" aria-hidden />
                        <span>
                          Heads up — this booking runs into night hours (after 8 PM ET).
                          Just double-check the time is right before you continue.
                        </span>
                      </div>
                    )}
                  </div>
                ) : isChoosingEnd ? (
                  <div className="space-y-1">
                    <div className="font-medium tracking-tight" data-testid="text-selection-day">
                      {fmtDayLong(selection!.start)}
                    </div>
                    <div className="font-mono text-sm tabular-nums">
                      Start · {fmtTime12(selection!.start)}
                    </div>
                    <div className="text-xs text-primary font-mono">
                      → click an end time
                    </div>
                  </div>
                ) : (
                  <div className="text-sm text-muted-foreground italic">
                    Select a time on the calendar.
                  </div>
                )}
              </div>

              <div className="px-5 py-4 bg-background/40">
                {breakdown && breakdown.lines.length > 0 && (
                  <div className="mb-3 space-y-1">
                    {breakdown.lines.map((line, idx) => (
                      <div
                        key={`${line.label}-${idx}`}
                        className="flex items-baseline justify-between gap-2 text-[11px]"
                      >
                        <div className="text-muted-foreground truncate">
                          <span className="text-foreground">{line.label}</span>
                          {line.detail && (
                            <span className="ml-1.5 font-mono text-[10px]">{line.detail}</span>
                          )}
                        </div>
                        <div className="font-mono tabular-nums">
                          {fmtMoney(line.amount)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex items-baseline justify-between">
                  <div className="text-eyebrow">Total</div>
                  <div className="font-mono text-2xl font-semibold tabular-nums" data-testid="text-total-price">
                    {breakdown ? fmtMoney(breakdown.total) : "$0.00"}
                  </div>
                </div>
                {!breakdown && (
                  <div className="mt-1 text-[11px] text-muted-foreground font-mono">
                    Pricing applies at selection
                  </div>
                )}
              </div>
            </dl>
            <div className="p-4 border-t border-card-border space-y-3">
              {/* Promo code */}
              {!promoOpen && !appliedPromo ? (
                <button
                  type="button"
                  onClick={() => setPromoOpen(true)}
                  className="text-[12px] font-medium text-primary hover:underline"
                  data-testid="button-show-promo"
                >
                  Have a promo code?
                </button>
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <Input
                      value={promoInput}
                      onChange={(e) => setPromoInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          setAppliedPromo(promoInput.trim() || null);
                        }
                      }}
                      placeholder="Promo code"
                      className="h-9 text-sm uppercase"
                      autoCapitalize="characters"
                      spellCheck={false}
                      data-testid="input-promo-code"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-9 shrink-0"
                      disabled={!promoInput.trim()}
                      onClick={() => setAppliedPromo(promoInput.trim() || null)}
                      data-testid="button-apply-promo"
                    >
                      Apply
                    </Button>
                    {appliedPromo && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-9 shrink-0 px-2 text-muted-foreground"
                        onClick={() => {
                          setAppliedPromo(null);
                          setPromoInput("");
                          setPromoOpen(false);
                        }}
                        data-testid="button-clear-promo"
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                  {appliedPromo && promoEval && (
                    <p
                      className={`text-[11px] ${
                        breakdown?.promoApplied ? "text-primary" : "text-destructive"
                      }`}
                      data-testid="text-promo-status"
                    >
                      {promoAlreadyRedeemed
                        ? "You've already used this code."
                        : breakdown?.promoApplied
                        ? promoEval.reason
                        : promoEval.reason || "That promo code isn’t valid."}
                    </p>
                  )}
                  {appliedPromo && !selection && (
                    <p className="text-[11px] text-muted-foreground">
                      Pick your session dates to see the discount applied.
                    </p>
                  )}
                </div>
              )}

              <PaymentMethodPicker
                value={paymentMethod}
                onChange={setPaymentMethod}
                subtotal={breakdown?.subtotal ?? 0}
                cardFee={breakdown?.cardFee ?? 0}
                disabled={createHoldPending}
              />
              <CancellationPolicyNotice />

              <label className="flex items-start gap-2.5 rounded-md border border-card-border bg-background/35 p-3 text-xs leading-relaxed cursor-pointer">
                <input
                  type="checkbox"
                  checked={policyAccepted}
                  onChange={(e) => setPolicyAccepted(e.target.checked)}
                  className="mt-0.5 h-4 w-4 accent-primary"
                  data-testid="checkbox-cancellation-policy"
                />
                <span>
                  I have read and agree to the Studio Clyx cancellation policy.
                </span>
              </label>

              {isRequest && (
                <div
                  className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200"
                  data-testid="notice-approval-request"
                >
                  <span className="font-semibold">This time needs our approval.</span>{" "}
                  Standard hours are {STANDARD_HOURS_LABEL}. We'll hold this slot and
                  reply as soon as we can
                  {paymentMethod === "card"
                    ? " — your card is authorised but not charged until we accept."
                    : " — no payment needed until we accept."}
                </div>
              )}

              <Button
                size="lg"
                className="w-full text-sm"
                onClick={handleBookNow}
                // Stay clickable when guest details are missing so the click can
                // surface the red required-field messages. Only hard-disable
                // while a hold is being placed.
                disabled={createHoldPending}
                data-testid="button-book-now"
              >
                {createHoldPending
                  ? isRequest
                    ? "Sending request…"
                    : "Placing hold…"
                  : isRequest
                  ? "Request this time"
                  : "Book now"}
                <ArrowRight className="w-4 h-4 ml-1.5" />
              </Button>
              {attemptedBook && missingRequired.length > 0 && (
                <div
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11px] text-destructive leading-relaxed"
                  data-testid="warning-missing-fields"
                  role="alert"
                >
                  <span className="font-medium">Please complete the highlighted field
                  {missingRequired.length > 1 ? "s" : ""} above:</span>{" "}
                  {missingRequired.join(", ")}.
                </div>
              )}
              {!attemptedBook && !guestValid && (
                <p className="text-[11px] text-muted-foreground text-center">
                  Complete guest details to continue.
                </p>
              )}
              {guestValid && !selection && (
                <p className="text-[11px] text-muted-foreground text-center">
                  Pick a start and end on the calendar.
                </p>
              )}
              {guestValid && isChoosingEnd && (
                <p className="text-[11px] text-primary text-center">
                  Click an end time on the calendar.
                </p>
              )}
              {guestValid && selection && !policyAccepted && (
                <p className="text-[11px] text-muted-foreground text-center">
                  Review and accept the cancellation policy to continue.
                </p>
              )}
            </div>
          </div>

          <div className="mt-4 px-1 text-[11px] text-muted-foreground leading-relaxed">
            {paymentMethod === "card" ? (
              <>
                Payment is collected by credit card at the time of booking via
                Stripe. Slots are held for {HOLD_DURATION_MINUTES} minutes pending
                payment.
              </>
            ) : (
              <>
                Payment is collected via Zelle to{" "}
                <span className="font-mono text-foreground">{ZELLE_RECIPIENT}</span>{" "}
                after you reserve. Slots are held for {HOLD_DURATION_MINUTES} minutes
                pending confirmation. Payment confirmation typically takes
                approximately 10–30 minutes.
              </>
            )}
          </div>
        </aside>
      </div>

      {/* Add-on details popup — full image/description + add to order.
          Closes on click-away or the corner X. */}
      <Dialog open={!!addonDetails} onOpenChange={(open) => !open && setAddonDetails(null)}>
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto" data-testid="dialog-addon-details">
          {addonDetails && (() => {
            const dQty = addonQty[addonDetails.id] ?? 0;
            const dSelected = dQty > 0;
            const dMax = addonDetails.quantityAvailable ?? 99;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="tracking-tight">{addonDetails.name}</DialogTitle>
                  <DialogDescription className="font-mono text-xs">
                    ${addonDetails.price.toFixed(2)}
                    {addonDetails.priceType === "per_item" ? " / each" : " flat"}
                  </DialogDescription>
                </DialogHeader>
                {addonDetails.imageUrl ? (
                  <img
                    src={addonDetails.imageUrl}
                    alt=""
                    className="w-full max-h-72 rounded-md object-cover"
                    loading="lazy"
                  />
                ) : (
                  <div className="w-full h-40 rounded-md bg-muted flex items-center justify-center">
                    <ShoppingBag className="w-8 h-8 text-muted-foreground" />
                  </div>
                )}
                {addonDetails.description ? (
                  <p className="text-sm text-muted-foreground leading-relaxed whitespace-pre-line">
                    {addonDetails.description}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground italic">No description provided.</p>
                )}
                <DialogFooter className="sm:justify-between gap-3 items-center">
                  {addonDetails.priceType === "per_item" ? (
                    dSelected ? (
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setAddonQuantity(addonDetails, dQty - 1)}
                          aria-label={`Decrease ${addonDetails.name}`}
                          data-testid="button-addon-details-decrement"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </Button>
                        <Input
                          type="number"
                          min={0}
                          max={dMax}
                          value={dQty}
                          onChange={(e) => {
                            const n = parseInt(e.target.value || "0", 10);
                            setAddonQuantity(addonDetails, Number.isFinite(n) ? n : 0);
                          }}
                          className="text-center font-mono w-16 h-8 text-sm"
                          data-testid="input-addon-details-qty"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          disabled={dQty >= dMax}
                          onClick={() => setAddonQuantity(addonDetails, dQty + 1)}
                          aria-label={`Increase ${addonDetails.name}`}
                          data-testid="button-addon-details-increment"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </Button>
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-primary ml-1">
                          <Check className="w-3.5 h-3.5" /> Added
                        </span>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        onClick={() => setAddonQuantity(addonDetails, 1)}
                        data-testid="button-addon-details-add"
                      >
                        <Plus className="w-4 h-4 mr-1.5" /> Add to order
                      </Button>
                    )
                  ) : dSelected ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setAddonQuantity(addonDetails, 0)}
                      data-testid="button-addon-details-remove"
                    >
                      Remove from order
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      onClick={() => setAddonQuantity(addonDetails, 1)}
                      data-testid="button-addon-details-add"
                    >
                      <Plus className="w-4 h-4 mr-1.5" /> Add to order
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setAddonDetails(null)}
                    data-testid="button-addon-details-done"
                  >
                    Done
                  </Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Confirmation dialog */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto" data-testid="dialog-confirm">
          <DialogHeader>
            <div className="text-eyebrow text-primary mb-1.5">
              {heldBooking?.requiresApproval
                ? "Awaiting our approval"
                : heldBooking?.paymentMethod === "card"
                ? "One step left"
                : "Hold confirmed"}
            </div>
            <DialogTitle className="tracking-tight">
              {heldBooking?.requiresApproval
                ? heldBooking?.paymentMethod === "card"
                  ? "Authorise your card to submit this request"
                  : "Request submitted — we'll be in touch"
                : heldBooking?.paymentMethod === "card"
                ? "Pay by card to confirm your booking"
                : "Send payment via Zelle to lock in your booking"}
            </DialogTitle>
            <DialogDescription className="leading-relaxed pt-1">
              {heldBooking?.requiresApproval ? (
                heldBooking?.paymentMethod === "card" ? (
                  <>
                    This time is outside our standard hours ({STANDARD_HOURS_LABEL}),
                    so we review it by hand. Enter your card to submit the request —
                    it's <strong>authorised, not charged</strong>. We only take
                    payment if we accept, and if we can't host it the authorisation
                    is released.
                  </>
                ) : (
                  <>
                    This time is outside our standard hours ({STANDARD_HOURS_LABEL}),
                    so we review it by hand. <strong>Nothing is booked yet and no
                    payment is needed.</strong> We're holding the slot, and if we can
                    host it we'll email you payment details.
                  </>
                )
              ) : heldBooking?.paymentMethod === "card" ? (
                <>
                  Enter your card details below. Your booking is confirmed the
                  moment the payment clears, and you'll receive a confirmation
                  email right after.
                </>
              ) : (
                <>
                  We've placed a {HOLD_DURATION_MINUTES}-minute hold. Studio Clyx will
                  confirm your booking once payment arrives — payment confirmation
                  typically takes approximately 10–30 minutes, and you'll receive a
                  confirmation email.
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          {heldBooking && (
            <div className="mt-2 rounded-md border border-card-border bg-background/50 divide-y divide-card-border text-sm">
              <ConfirmRow label="Space" value={SPACES.find((s) => s.id === heldBooking.spaceId)!.name} />
              <ConfirmRow
                label="Activity"
                value={ACTIVITIES.find((a) => a.id === heldBooking.activityId)!.name}
              />
              <ConfirmRow
                label="When"
                value={
                  <span className="font-mono text-xs tabular-nums">
                    {fmtTime12(new Date(heldBooking.start))} → {fmtTime12(new Date(heldBooking.end))} ·{" "}
                    {fmtDayLong(new Date(heldBooking.start))}
                  </span>
                }
              />
              <ConfirmRow
                label="Guests"
                value={`${heldBooking.guestCount} ${heldBooking.guestCount === 1 ? "guest" : "guests"}`}
              />
              {heldBooking.alcohol && (
                <ConfirmRow label="Alcohol" value="Yes (+$50)" />
              )}
              {heldBooking.activityNote && (
                <ConfirmRow
                  label="Your plans"
                  value={
                    <span className="text-xs whitespace-pre-wrap">
                      {heldBooking.activityNote}
                    </span>
                  }
                />
              )}
              {heldBooking.addons.length > 0 && (
                <ConfirmRow
                  label="Add-ons"
                  value={
                    <span className="text-xs">
                      {heldBooking.addons
                        .map((a) =>
                          a.priceType === "flat" ? a.name : `${a.name} × ${a.quantity}`
                        )
                        .join(", ")}
                    </span>
                  }
                />
              )}
              {heldBreakdown && (
                <div className="px-3.5 py-2.5 space-y-1">
                  {heldBreakdown.lines.map((line, idx) => (
                    <div
                      key={`${line.label}-${idx}`}
                      className="flex items-baseline justify-between gap-2 text-[11px]"
                    >
                      <span className="text-muted-foreground">
                        <span className="text-foreground">{line.label}</span>
                        {line.detail && (
                          <span className="ml-1.5 font-mono text-[10px]">{line.detail}</span>
                        )}
                      </span>
                      <span className="font-mono tabular-nums">{fmtMoney(line.amount)}</span>
                    </div>
                  ))}
                </div>
              )}
              <ConfirmRow
                label="Total"
                value={
                  <span className="font-mono font-semibold">
                    {fmtMoney(heldBreakdown?.total ?? 0)}
                  </span>
                }
              />
            </div>
          )}

          {/* Payment handoff — card or Zelle, based on what the customer chose */}
          {heldBooking?.paymentMethod === "card" ? (
            <div className="mt-3 space-y-2">
              {stripeError && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive">
                  {stripeError}
                </div>
              )}
              {stripeIntent && stripeIntent.clientSecret ? (
                <StripePaymentBlock
                  clientSecret={stripeIntent.clientSecret}
                  publishableKey={stripeIntent.publishableKey ?? stripeConfig?.publishableKey ?? null}
                  customerTotal={stripeIntent.customerTotal ?? heldBreakdown?.total ?? 0}
                  cardFeeAmount={stripeIntent.cardFeeAmount ?? heldBreakdown?.cardFee ?? 0}
                  bookingId={heldBooking.id}
                  simulationMode={stripeIntent.mode === "simulation"}
                />
              ) : (
                !stripeError && (
                  <div className="rounded-md border border-card-border bg-background/50 p-4 text-xs text-muted-foreground">
                    Loading secure card form…
                  </div>
                )
              )}
            </div>
          ) : heldBooking?.requiresApproval ? (
            <div className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-4">
              <div className="text-eyebrow text-amber-800 dark:text-amber-200 mb-2">
                No payment yet
              </div>
              <p className="text-xs leading-relaxed text-amber-900 dark:text-amber-100">
                Don't send anything yet. If we can host this time we'll email you
                payment details, and your booking is confirmed once payment lands.
                We're holding the slot while we review.
              </p>
            </div>
          ) : (
            <div className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-4">
              <div className="text-eyebrow text-primary mb-2">Zelle payment</div>
              <div className="flex items-center justify-between gap-3">
                <code className="font-mono text-sm break-all" data-testid="text-zelle-recipient">
                  {ZELLE_RECIPIENT}
                </code>
                <Button size="sm" variant="outline" onClick={copyZelle} data-testid="button-copy-zelle">
                  {copied ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
                Open your bank's Zelle, send the total above to this address, and include your name in
                the memo.
              </p>
            </div>
          )}

          <CancellationPolicyNotice compact />

          {/* Hold timer — only for Zelle. Card payments are instant so a
              countdown would be misleading. */}
          {heldBooking?.paymentMethod !== "card" &&
            !heldBooking?.requiresApproval &&
            heldBooking?.holdExpiresAt && (
            <div className="mt-2 flex items-center justify-between text-xs px-1">
              <span className="text-muted-foreground">Hold expires in</span>
              <span className="font-mono tabular-nums" data-testid="text-hold-timer">
                {String(mm).padStart(2, "0")}:{String(ss).padStart(2, "0")}
              </span>
            </div>
          )}

          <DialogFooter className="mt-3">
            <Button variant="outline" onClick={() => setConfirmOpen(false)} data-testid="button-close-confirm">
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Section({
  title,
  eyebrow,
  children,
  note,
}: {
  title: string;
  eyebrow: string;
  children: React.ReactNode;
  note?: string;
}) {
  return (
    <section>
      <div className="flex items-baseline justify-between mb-3">
        <h2 className="font-semibold tracking-tight text-base flex items-baseline gap-2.5">
          <span className="font-mono text-[11px] text-muted-foreground">{eyebrow}</span>
          {title}
        </h2>
        {note && <p className="text-xs text-muted-foreground hidden md:block max-w-md text-right">{note}</p>}
      </div>
      {children}
    </section>
  );
}

function Field({
  label,
  required,
  hint,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <Label className="text-xs font-medium mb-1.5 flex items-center gap-1.5">
        <span>
          {label}
          {required && (
            <span className="text-destructive ml-0.5" aria-hidden>
              *
            </span>
          )}
        </span>
        {!required && hint ? (
          <span className="text-muted-foreground text-[10px]">{hint}</span>
        ) : null}
      </Label>
      {children}
      {error && <p className="mt-1 text-[11px] text-destructive">{error}</p>}
    </div>
  );
}

function SummaryRow({ label, value, icon }: { label: string; value: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="px-5 py-3 flex items-center justify-between gap-4">
      <div className="flex items-center gap-2 text-eyebrow">
        {icon && <span className="text-muted-foreground">{icon}</span>}
        {label}
      </div>
      <div className="text-sm font-medium truncate text-right">{value}</div>
    </div>
  );
}

function ConfirmRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="px-3.5 py-2.5 flex items-center justify-between gap-4">
      <span className="text-eyebrow">{label}</span>
      <span className="text-sm font-medium text-right">{value}</span>
    </div>
  );
}

function PaymentMethodPicker({
  value,
  onChange,
  subtotal,
  cardFee,
  disabled,
}: {
  value: PaymentMethod;
  onChange: (next: PaymentMethod) => void;
  subtotal: number;
  cardFee: number;
  disabled?: boolean;
}) {
  return (
    <div
      className="rounded-md border border-card-border bg-background/45 p-3"
      data-testid="payment-method-picker"
    >
      <div className="text-eyebrow text-primary mb-2">Payment method</div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onChange("zelle")}
          disabled={disabled}
          className={cn(
            "rounded-md border p-2.5 text-left transition-colors",
            value === "zelle"
              ? "border-primary bg-primary/5"
              : "border-card-border bg-background/40 hover:border-primary/40",
            disabled && "opacity-60 cursor-not-allowed"
          )}
          data-testid="payment-method-zelle"
        >
          <div className="flex items-center gap-1.5 text-xs font-medium">
            <Banknote className="w-3.5 h-3.5 text-primary" />
            Zelle
          </div>
          <div className="mt-0.5 text-[10px] text-muted-foreground leading-tight">
            No fee · pay after holding
          </div>
        </button>
        <button
          type="button"
          onClick={() => onChange("card")}
          disabled={disabled}
          className={cn(
            "rounded-md border p-2.5 text-left transition-colors",
            value === "card"
              ? "border-primary bg-primary/5"
              : "border-card-border bg-background/40 hover:border-primary/40",
            disabled && "opacity-60 cursor-not-allowed"
          )}
          data-testid="payment-method-card"
        >
          <div className="flex items-center gap-1.5 text-xs font-medium">
            <CreditCard className="w-3.5 h-3.5 text-primary" />
            Credit card
          </div>
          <div className="mt-0.5 text-[10px] text-muted-foreground leading-tight">
            {subtotal > 0
              ? `+${fmtMoney(cardFee)} processing fee`
              : "Adds 2.9% + $0.30 fee"}
          </div>
        </button>
      </div>
      {value === "card" && subtotal > 0 && (
        <p className="mt-2 text-[10px] text-muted-foreground leading-relaxed">
          The card processing fee passes through Stripe's exact cost so Studio
          Clyx receives the full booking total. Choose Zelle to avoid it.
        </p>
      )}
    </div>
  );
}

function CancellationPolicyNotice({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-md border border-card-border bg-background/45",
        compact ? "mt-3 p-3" : "p-3"
      )}
      data-testid={compact ? "card-cancellation-policy-dialog" : "card-cancellation-policy"}
    >
      <div className="text-eyebrow text-primary mb-2">{CANCELLATION_POLICY_TITLE}</div>
      <p className="text-xs text-muted-foreground leading-relaxed mb-2">
        Bookings are confirmed upon receipt of payment and are subject to the following terms:
      </p>
      <ul className="space-y-1.5 text-[11px] text-muted-foreground leading-relaxed list-disc pl-4">
        {CANCELLATION_POLICY_ITEMS.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-foreground leading-relaxed">
        {CANCELLATION_POLICY_ACKNOWLEDGEMENT}
      </p>
      {compact && (
        <p className="mt-2 text-[11px] text-muted-foreground leading-relaxed">
          {CANCELLATION_CONTACT_LINE}
        </p>
      )}
    </div>
  );
}
