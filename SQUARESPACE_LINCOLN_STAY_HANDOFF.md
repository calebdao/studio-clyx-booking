# Handoff: Build the Lincoln Apartment monthly-stay page on Squarespace

This is a self-contained brief for an agent (ChatGPT Astra or otherwise) that has
access to the `studioclyx.com` Squarespace site but no access to this codebase
or this conversation. Everything it needs to do the work is below — no other
context should be required.

## Goal

Studio Clyx (Brooklyn, NYC) added a new booking product: the Lincoln Apartment
can now be booked for monthly stays (30+ nights), not just hourly
production/event sessions. There is currently **no page on `studioclyx.com`
that mentions this** — the only existing Lincoln page, `/lincolnapt`, is 100%
about hourly production/event use ($60–80/hr). The task is to add a **new,
separate** page for the monthly-stay product and cross-link it with the
existing page.

Do **not** edit `/lincolnapt`'s existing hourly content, and do **not** merge
the two topics onto one page — they target different searchers (someone
looking for a photoshoot space vs. someone looking for a month-long furnished
apartment) and mixing them dilutes both.

## Scope of work

1. Create a new page at `studioclyx.com/lincoln-monthly-stay`.
2. Add the copy below to it.
3. Add one link/button on the existing `/lincolnapt` page pointing to the new
   page (see "Required cross-link" below) — this is a new addition, don't
   remove or rearrange anything already on that page.
4. Do NOT create a Squarespace member account, booking form, or payment flow
   of any kind on this page — the actual booking happens on a separate booking
   app, this page only needs to link out to it (see CTA below).

## Constraints — read before writing anything

- **Never hardcode the nightly rate or the minimum-nights number as a fixed
  value in page text.** Both are set in an admin panel elsewhere and can
  change at any time — the ones in this document are a snapshot, not a
  constant. The copy below is written to avoid stating these outright for
  exactly this reason. If you deviate from the copy and want to state a
  number, fetch the live value first:
  `curl https://studio-clyx-booking.onrender.com/api/stay-pricing` →
  returns e.g. `{"nightlyRate":150,"minNights":30}`. As of this document,
  that's **$150/night, 30-night minimum** — but confirm it's still current
  before publishing if you use it anywhere.
- **No fabricated claims.** Don't say "formerly on Airbnb," don't invent
  guest counts/reviews/testimonials, don't claim specific savings percentages
  vs. other platforms. Stick to the copy provided or clearly-true statements.
- **Images**: use 2–3 real photos from the existing Lincoln Apartment gallery
  already on `/lincolnapt` (12 images there). Don't source stock photos.
- **This does not require a Squarespace Business-plan Code Block.** Everything
  below works with plain text/image/button content blocks. There's an
  *optional* upgrade at the bottom if Code Blocks are available — skip it if
  not, the page works fine without it.

## Page settings

- **URL slug**: `/lincoln-monthly-stay`
- **SEO Title**: `Monthly Furnished Apartment Rental in Brooklyn | Studio Clyx`
- **SEO Description**: `A curated mid-century 2-bedroom in Brooklyn, available for 30+ night stays. Book direct with Studio Clyx — personally reviewed, no marketplace fees.`

## Page content, block by block

**Hero heading:**
> A curated Brooklyn apartment, booked direct.

**Hero subtext:**
> Mid-century two-bedroom with a living room, full kitchen, natural light, a blush bedroom, and artful details throughout. Available for extended stays — book directly with us, not through a marketplace.

**Hero button** — label `Request Your Stay →`, link to:
```
https://studio-clyx-booking.onrender.com/#/?space=lincoln-apartment&mode=stay
```
(This is the actual booking app, pre-set to the Lincoln Apartment in monthly-stay
mode. It's an off-site link by design — the booking flow lives there, not on
Squarespace.)

**Section — "Why book direct":**
> **No marketplace fees.** What you pay goes toward your stay, not a guest-service surcharge stacked on top of it.
>
> **Personally reviewed.** Every request is reviewed by a real person before it's approved — this isn't an instant-book listing.
>
> **Direct contact.** You're talking to the people who actually run the space.

**Section — "How it works":**
> 1. **Request your dates** — pick a check-in and check-out.
> 2. **We personally review it** — your card is authorized, not charged, while we review.
> 3. **Approved and confirmed** — your card is only charged once your stay is approved.

**Section — "Pricing":**
> Pricing is based on length of stay — request your dates to see your exact rate before you commit to anything.
>
> **[Request Your Stay →]** (same link as the hero button above)

**Section — "Cancellation policy":**
> Full refund (minus the non-refundable card processing fee) if you cancel 30 or more days before your check-in date. Inside that window, the stay total is non-refundable. Full terms are shown again before you confirm your request.

**Section — "FAQ":**
> **Is my card charged right away?**
> No — it's authorized at request, and only charged once your stay is approved.
>
> **Do I need to be vetted?**
> Every stay request is personally reviewed before approval.
>
> **What's the minimum stay?**
> We're set up for month-long stays, not short trips.

**Footer:**
> Studio Clyx · Brooklyn, NY · Looking for the apartment by the hour for a shoot or event instead? See [the full Lincoln Apartment page](https://www.studioclyx.com/lincolnapt).

## Required cross-link

On the existing `/lincolnapt` page, add one link or button (doesn't need to be
prominent — a line of text is fine) pointing to the new page:

> Staying 30+ nights? [Book your monthly stay →](https://www.studioclyx.com/lincoln-monthly-stay)

Place it anywhere reasonable on that page without disrupting the existing
layout — near the top (so stay-seekers self-select early) or near the
"BOOK NOW" button (so it reads as a second booking option) both work.

## Verification checklist before calling this done

1. `studioclyx.com/lincoln-monthly-stay` loads and matches the copy above.
2. The hero button and the pricing-section button both open
   `https://studio-clyx-booking.onrender.com/#/?space=lincoln-apartment&mode=stay`
   in a new tab, and that page actually shows the Lincoln Apartment pre-selected
   with "Monthly Stay" mode active (not a default hourly view).
3. `/lincolnapt` now has the new link to `/lincoln-monthly-stay`, and everything
   that was already on that page is untouched.
4. SEO Title/Description fields are saved on the new page (check Squarespace's
   page settings panel, not just the visible heading).
5. Page renders correctly on mobile width.

## Optional upgrade (only if Squarespace Code Blocks are available)

If the plan supports Code Blocks, the pricing section can show the live rate
instead of the generic "request your dates" copy. Replace the pricing section
text with:

```html
<p>
  <span id="stay-rate-text">Loading current rate&hellip;</span> ·
  <span id="stay-min-nights-text">30-night minimum</span>
</p>
<script>
(function () {
  fetch("https://studio-clyx-booking.onrender.com/api/stay-pricing")
    .then(function (r) { return r.json(); })
    .then(function (d) {
      var rate = document.getElementById("stay-rate-text");
      var min = document.getElementById("stay-min-nights-text");
      if (rate && typeof d.nightlyRate === "number") rate.textContent = "$" + d.nightlyRate + " / night";
      if (min && typeof d.minNights === "number") min.textContent = d.minNights + "-night minimum";
    })
    .catch(function () {
      var rate = document.getElementById("stay-rate-text");
      if (rate) rate.textContent = "Contact us for current rate";
    });
})();
</script>
```

This fetches the real, current rate every time the page loads, so it can never
go stale. If Code Blocks aren't available on the current plan, skip this
entirely — the generic copy above works fine without it.

## If something doesn't fit or isn't possible

If any instruction above can't be followed exactly (e.g. Squarespace's editor
doesn't support a particular layout, or `/lincolnapt`'s structure makes the
cross-link awkward), use judgment to adapt the *presentation* — but don't
change the substance (the CTA URL, the absence of hardcoded prices, or the
constraint against merging the two pages). Flag anything you had to deviate
from back to the site owner.
