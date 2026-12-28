import { useMemo } from "react";
import {
  Booking,
  SpaceId,
  bookingsToOccupiedSlots,
  nyWallToUtc,
  validateStayDates,
} from "@/lib/booking-data";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// ---------------------------------------------------------------------------
// Check-in / check-out date picker for a monthly stay. Deliberately two plain
// native date inputs rather than a custom calendar grid — accessible and
// cross-device for free, and a full click-to-select calendar is a much bigger
// component with its own real risk (mobile behavior, keyboard nav) that
// nothing here was specifically asked for. The availability check below is a
// best-effort client-side preview; the server re-validates and is the actual
// authority (previewBookingConflict), so an imperfect preview here can't let a
// real double-booking through.
// ---------------------------------------------------------------------------

function todayNyDateStr(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
  }).format(new Date());
}

/** Every half-hour slot ISO key for one NY calendar day (48 slots). */
function daySlotKeys(dateStr: string): string[] {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const keys: string[] = [];
  for (let i = 0; i < 48; i++) {
    const minutes = i * 30;
    const dt = nyWallToUtc(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60);
    keys.push(dt.toISOString());
  }
  return keys;
}

export interface StayDatePickerProps {
  spaceId: SpaceId;
  bookings: Booking[];
  minNights: number;
  nightlyRate: number;
  checkInDate: string;
  checkOutDate: string;
  onChange: (checkInDate: string, checkOutDate: string) => void;
}

export function StayDatePicker({
  spaceId,
  bookings,
  minNights,
  nightlyRate,
  checkInDate,
  checkOutDate,
  onChange,
}: StayDatePickerProps) {
  const today = useMemo(() => todayNyDateStr(), []);

  const validation = useMemo(() => {
    if (!checkInDate || !checkOutDate) return null;
    return validateStayDates({ checkInDate, checkOutDate, minNights });
  }, [checkInDate, checkOutDate, minNights]);

  // Best-effort day-level conflict check against what's already on the
  // calendar for this space. Blocks the night BEFORE check-out through
  // check-in (the nights actually occupied), not the check-out day itself.
  const dayConflict = useMemo(() => {
    if (!validation?.ok) return false;
    const occupied = bookingsToOccupiedSlots(bookings, spaceId);
    const start = new Date(validation.start).getTime();
    const end = new Date(validation.end).getTime();
    for (let t = start; t < end; t += 24 * 60 * 60 * 1000) {
      const dateStr = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
      }).format(new Date(t));
      if (daySlotKeys(dateStr).some((k) => occupied.has(k))) return true;
    }
    return false;
  }, [validation, bookings, spaceId]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs font-medium">Check-in</Label>
          <Input
            type="date"
            min={today}
            value={checkInDate}
            onChange={(e) => onChange(e.target.value, checkOutDate)}
            className="font-mono"
            data-testid="input-stay-checkin"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-medium">Check-out</Label>
          <Input
            type="date"
            min={checkInDate || today}
            value={checkOutDate}
            onChange={(e) => onChange(checkInDate, e.target.value)}
            className="font-mono"
            data-testid="input-stay-checkout"
          />
        </div>
      </div>

      {checkInDate && checkOutDate && (
        <div
          className={
            validation?.ok && !dayConflict
              ? "rounded-md border border-primary/30 bg-primary/5 px-3.5 py-3 text-xs"
              : "rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-3 text-xs text-destructive"
          }
          data-testid="text-stay-availability"
        >
          {!validation?.ok
            ? validation?.reason
            : dayConflict
            ? "Part of this window is already booked — try different dates."
            : `${validation.nights} nights × $${nightlyRate}/night = $${(
                validation.nights * nightlyRate
              ).toLocaleString()} before any card processing fee.`}
        </div>
      )}
    </div>
  );
}
