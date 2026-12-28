import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AddOnCatalogItem,
  Booking,
  computePriceBreakdown,
  fmtDay,
  fmtDayLong,
  fmtMoney,
  fmtTime12,
  NY_TZ,
  nyParts,
  nyWallToUtc,
  SPACES,
  spaceById,
  activityById,
  STUDIO_OWNER_EMAIL,
} from "@/lib/booking-data";
import {
  CreateAddOnFields,
  useAdmin,
  useAdminAddOns,
  useAdminAnalytics,
  type BookingAnalytics,
  useAddOnMutations,
  useBookings,
  useAdminBookings,
  useAgentConversations,
  useAgentDraftActions,
  useSuggestReply,
  useAgentKnowledge,
  useAgentKnowledgeMutations,
  useAgentInstructions,
  useSaveAgentInstructions,
  useStayPricing,
  useSaveStayPricing,
  type AgentConversation,
  type AgentDraft,
} from "@/lib/booking-store";
import {
  BOOKING_INSTRUCTION_KEYS,
  BOOKING_INSTRUCTION_LABELS,
  ADDON_CATEGORIES,
  ADDON_CATEGORY_LABELS,
} from "@shared/schema";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RTooltip,
  Legend,
} from "recharts";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CheckCircle2,
  Mail,
  Clock,
  Lock,
  X,
  AlertTriangle,
  ExternalLink,
  ShieldCheck,
  ShieldX,
  KeyRound,
  Activity as ActivityIcon,
  Loader2,
  Plus,
  Trash2,
  Power,
  PowerOff,
  Users,
  Wine,
  ShoppingBag,
  ImageOff,
  Inbox,
  Send,
  MessageSquare,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";

type IntegrationStatus = {
  google: {
    name: string;
    mode: "live" | "simulation";
    detail: { spaceId: string; envVar: string; configured: boolean; live: boolean }[];
    credentialEnv: string;
    credentialConfigured: boolean;
    credentialError?: string | null;
    liveSpaces: number;
    totalSpaces: number;
  };
  resend: {
    name: string;
    mode: "live" | "simulation";
    credentialEnv: string;
    credentialConfigured: boolean;
    fromEnv: string;
    fromConfigured: boolean;
  };
  adminGate: {
    name: string;
    mode: "live" | "simulation";
    credentialEnv: string;
    credentialConfigured: boolean;
    defaultPinHint: string | null;
  };
};

export default function AdminPage() {
  const { isUnlocked } = useAdmin();
  if (!isUnlocked) return <AdminGate />;
  return <AdminConsole />;
}

function AdminConsole() {
  // Insights tab is gated by an extra owner-only PIN. Lifted here so it survives
  // tab switches (Radix unmounts inactive tab content).
  const [insightsPin, setInsightsPin] = useState<string | null>(null);
  const {
    confirmPaymentAsync,
    releaseHoldAsync,
    rejectBookingAsync,
    approveRequestAsync,
    declineRequestAsync,
    now,
    mutationPendingId,
  } = useBookings();
  // Full records (with guest contact + pricing) from the PIN-gated feed. The
  // shared context only carries the public, PII-stripped availability.
  const { data: adminBookings } = useAdminBookings();
  const bookings = adminBookings ?? [];
  const { lock } = useAdmin();
  const { toast } = useToast();
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  // Declining an out-of-hours request opens a dialog so the operator can
  // optionally tell the guest why — a bare "we can't host this" invites a
  // reply asking why, which is a round trip neither side wants.
  const [declineId, setDeclineId] = useState<string | null>(null);
  const [declineReason, setDeclineReason] = useState("");
  const [emailToast, setEmailToast] = useState<{
    email: string;
    mode: "live" | "simulation";
    ok: boolean;
    detail?: string;
  } | null>(null);

  const integrations = useQuery<IntegrationStatus>({
    queryKey: ["/api/integrations/status"],
  });

  const agentConversations = useAgentConversations();
  const inboxPending = (agentConversations.data ?? []).filter((c) =>
    c.drafts.some((d) => d.status === "pending")
  ).length;

  const pending = bookings
    .filter((b) => b.status === "held" || b.status === "pending")
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const confirmed = bookings
    .filter((b) => b.status === "confirmed")
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());

  const target = confirmId ? bookings.find((b) => b.id === confirmId) : null;

  async function doConfirm() {
    if (!target) return;
    const guestEmail = target.guest.email;
    try {
      const result = await confirmPaymentAsync(target.id);
      setConfirmId(null);
      const email = result.email;
      const mode = email?.mode ?? "simulation";
      const ok = email?.ok ?? true;
      const detail = !ok
        ? email?.error ?? `Send failed (status ${email?.status ?? "?"})`
        : email?.reason;
      setEmailToast({ email: guestEmail, mode, ok, detail });
      setTimeout(() => setEmailToast(null), 6000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not confirm.";
      toast({
        title: "Could not confirm booking",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  async function doRelease(id: string) {
    try {
      await releaseHoldAsync(id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not release hold.";
      toast({
        title: "Could not release hold",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  async function doApprove(id: string) {
    try {
      await approveRequestAsync(id);
      toast({
        title: "Request approved",
        description: "The guest's card has been charged.",
      });
    } catch (err) {
      // Most likely cause is a lapsed card authorisation (~7 days), so show the
      // server's message rather than a generic failure.
      const msg = err instanceof Error ? err.message : "Could not approve request.";
      toast({
        title: "Could not approve request",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  async function doDecline() {
    if (!declineId) return;
    const reason = declineReason.trim();
    try {
      await declineRequestAsync(declineId, reason || undefined);
      setDeclineId(null);
      setDeclineReason("");
      toast({
        title: "Request declined",
        description: reason
          ? "Slot released, authorisation cancelled, and your note was emailed to the guest."
          : "Slot released, card authorisation cancelled, and the guest has been told.",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not decline request.";
      toast({
        title: "Could not decline request",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  async function doReject() {
    if (!rejectId) return;
    try {
      await rejectBookingAsync(rejectId);
      setRejectId(null);
      toast({
        title: "Booking rejected",
        description: "Hold removed and calendar slot released.",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not reject booking.";
      toast({
        title: "Could not reject booking",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  const rejectTarget = rejectId ? bookings.find((b) => b.id === rejectId) : null;
  const declineTarget = declineId
    ? bookings.find((b) => b.id === declineId)
    : null;

  return (
    <div className="max-w-[1280px] mx-auto px-5 lg:px-8 py-8 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
        <div>
          <div className="text-eyebrow mb-2 flex items-center gap-2">
            <ShieldCheck className="w-3 h-3" />
            Operator console · preview
          </div>
          <h1 className="text-xl lg:text-[1.875rem] font-semibold tracking-tight leading-[1.15]">
            Bookings dashboard
          </h1>
          <p className="mt-2 text-sm text-muted-foreground max-w-xl">
            Review pending holds, confirm payments, and see what's already on the calendar.
            PIN-gated. Production keys arrive via env vars; bookings persist in the
            backend and reflect server state. Owner of record:{" "}
            <span className="font-mono text-foreground">{STUDIO_OWNER_EMAIL}</span>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <KpiPill label="Pending" value={pending.length} tone="warn" />
          <KpiPill label="Confirmed" value={confirmed.length} tone="ok" />
          <Button
            size="sm"
            variant="outline"
            onClick={lock}
            data-testid="button-lock-admin"
          >
            <Lock className="w-3.5 h-3.5 mr-1.5" /> Lock
          </Button>
        </div>
      </div>

      {/* Integration status callout (above tabs so it's always visible) */}
      <IntegrationsCallout status={integrations.data} loading={integrations.isLoading} />

      <Tabs defaultValue="pending" className="space-y-5">
        <TabsList className="bg-muted/40">
          <TabsTrigger value="pending" data-testid="tab-pending">
            Pending <span className="ml-2 font-mono text-[11px]">{pending.length}</span>
          </TabsTrigger>
          <TabsTrigger value="confirmed" data-testid="tab-confirmed">
            Confirmed <span className="ml-2 font-mono text-[11px]">{confirmed.length}</span>
          </TabsTrigger>
          <TabsTrigger value="calendar" data-testid="tab-calendar">
            Calendar
          </TabsTrigger>
          <TabsTrigger value="insights" data-testid="tab-insights">
            Insights
          </TabsTrigger>
          <TabsTrigger value="addons" data-testid="tab-addons">
            Add-ons
          </TabsTrigger>
          <TabsTrigger value="inbox" data-testid="tab-inbox">
            <Inbox className="w-3.5 h-3.5 mr-1.5" /> Inbox
            {inboxPending > 0 && (
              <span className="ml-2 font-mono text-[11px] rounded-full bg-amber-500/15 text-amber-700 px-1.5">
                {inboxPending}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="knowledge" data-testid="tab-knowledge">
            Knowledge
          </TabsTrigger>
          <TabsTrigger value="instructions" data-testid="tab-instructions">
            Access Instructions
          </TabsTrigger>
          <TabsTrigger value="stay-pricing" data-testid="tab-stay-pricing">
            Lincoln Pricing
          </TabsTrigger>
        </TabsList>

        {/* PENDING */}
        <TabsContent value="pending" className="space-y-3">
          {pending.length === 0 ? (
            <EmptyState
              title="No pending holds"
              detail="Out-of-hours requests land here awaiting your approval. Standard-hours bookings confirm themselves by card and won't appear."
            />
          ) : (
            pending.map((b) => (
              <div key={b.id}>
                {b.requiresApproval && !b.approvedAt && b.activityId === "stay" && (
                  <StayVettingChecklist booking={b} />
                )}
                <BookingRow
                  booking={b}
                  now={now}
                  actions={
                  b.requiresApproval && !b.approvedAt ? (
                    <>
                      <Button
                        size="sm"
                        onClick={() => doApprove(b.id)}
                        disabled={mutationPendingId === b.id}
                        data-testid={`button-approve-${b.id}`}
                      >
                        {mutationPendingId === b.id ? (
                          <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                        )}
                        {b.paymentMethod === "card"
                          ? "Approve & charge card"
                          : "Approve & request payment"}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setDeclineReason("");
                          setDeclineId(b.id);
                        }}
                        disabled={mutationPendingId === b.id}
                        data-testid={`button-decline-${b.id}`}
                      >
                        <ShieldX className="w-3.5 h-3.5 mr-1.5" />
                        Decline
                      </Button>
                    </>
                  ) : (
                  <>
                    <Button
                      size="sm"
                      onClick={() => setConfirmId(b.id)}
                      data-testid={`button-confirm-${b.id}`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
                      Confirm payment
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setRejectId(b.id)}
                      disabled={mutationPendingId === b.id}
                      data-testid={`button-reject-${b.id}`}
                    >
                      <ShieldX className="w-3.5 h-3.5 mr-1.5" />
                      Reject
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => doRelease(b.id)}
                      disabled={mutationPendingId === b.id}
                      data-testid={`button-release-${b.id}`}
                    >
                      {mutationPendingId === b.id ? (
                        <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                      ) : (
                        <X className="w-3.5 h-3.5 mr-1.5" />
                      )}
                      Release
                    </Button>
                  </>
                  )
                }
                />
              </div>
            ))
          )}
        </TabsContent>

        {/* CONFIRMED */}
        <TabsContent value="confirmed" className="space-y-3">
          {confirmed.length === 0 ? (
            <EmptyState title="Nothing confirmed yet" detail="Locked-in bookings will appear here." />
          ) : (
            confirmed.map((b) => (
              <BookingRow
                key={b.id}
                booking={b}
                now={now}
                actions={
                  <span className="inline-flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
                    <Lock className="w-3 h-3" />
                    locked
                  </span>
                }
              />
            ))
          )}
        </TabsContent>

        {/* CALENDAR PREVIEW */}
        <TabsContent value="calendar">
          <CalendarPreview bookings={bookings} />
        </TabsContent>

        <TabsContent value="insights">
          <InsightsPanel insightsPin={insightsPin} setInsightsPin={setInsightsPin} />
        </TabsContent>

        {/* ADD-ONS MANAGER */}
        <TabsContent value="addons">
          <AddOnsManager />
        </TabsContent>

        {/* PEERSPACE EMAIL INBOX */}
        <TabsContent value="inbox" className="space-y-3">
          <InboxTab
            conversations={agentConversations.data ?? []}
            loading={agentConversations.isLoading}
            bookings={bookings}
          />
        </TabsContent>

        {/* AGENT KNOWLEDGE BASE EDITOR */}
        <TabsContent value="knowledge">
          <KnowledgeTab />
        </TabsContent>

        {/* BOOKING ACCESS-INSTRUCTION TEMPLATES */}
        <TabsContent value="instructions">
          <InstructionsTab />
        </TabsContent>

        {/* LINCOLN APARTMENT MONTHLY-STAY PRICING */}
        <TabsContent value="stay-pricing">
          <StayPricingTab />
        </TabsContent>
      </Tabs>

      {/* Confirm dialog */}
      <Dialog open={!!confirmId} onOpenChange={(o) => !o && setConfirmId(null)}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-confirm-payment">
          <DialogHeader>
            <div className="text-eyebrow text-primary mb-1.5">Confirm payment</div>
            <DialogTitle className="tracking-tight">Lock in this booking?</DialogTitle>
            <DialogDescription className="leading-relaxed">
              This marks the booking as paid, blocks the slots, and sends a confirmation email to the
              guest. In production, it would also write the event to the corresponding Google Calendar.
            </DialogDescription>
          </DialogHeader>
          {target && (() => {
            const slots = Math.round(
              (new Date(target.end).getTime() - new Date(target.start).getTime()) /
                (30 * 60 * 1000)
            );
            const breakdown = computePriceBreakdown({
              activity: activityById(target.activityId),
              slots,
              guestCount: target.guestCount,
              alcohol: target.alcohol,
              activityId: target.activityId,
              addons: target.addons,
              paymentMethod: target.paymentMethod,
              promoCode: target.promoCode ?? null,
              startIso: target.start,
            });
            return (
              <div className="mt-2 rounded-md border border-card-border bg-background/40 divide-y divide-card-border text-sm">
                <Row label="Guest" value={`${target.guest.firstName} ${target.guest.lastName}`} />
                <Row label="Email" value={target.guest.email} />
                <Row label="Space" value={spaceById(target.spaceId).name} />
                <Row
                  label="When"
                  value={
                    <span className="font-mono text-xs tabular-nums">
                      {fmtTime12(new Date(target.start))} → {fmtTime12(new Date(target.end))} ·{" "}
                      {fmtDay(new Date(target.start))}
                    </span>
                  }
                />
                <Row
                  label="Payment"
                  value={
                    target.paymentMethod === "card"
                      ? target.paidAt
                        ? "Credit card · paid via Stripe"
                        : "Credit card · awaiting Stripe webhook"
                      : "Zelle"
                  }
                />
                <Row label="Guests" value={`${target.guestCount}`} />
                {target.alcohol && <Row label="Alcohol" value="Yes (+$50)" />}
                {target.activityNote && (
                  <Row
                    label="Their plans"
                    value={
                      <span className="text-xs whitespace-pre-wrap">
                        {target.activityNote}
                      </span>
                    }
                  />
                )}
                {target.addons.length > 0 && (
                  <Row
                    label="Add-ons"
                    value={
                      <span className="text-xs">
                        {target.addons
                          .map((a) =>
                            a.priceType === "flat" ? a.name : `${a.name} × ${a.quantity}`
                          )
                          .join(", ")}
                      </span>
                    }
                  />
                )}
                <div className="px-3.5 py-2.5 space-y-1">
                  {breakdown.lines.map((line, idx) => (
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
                <Row
                  label="Total"
                  value={
                    <span className="font-mono font-semibold">
                      {fmtMoney(breakdown.total)}
                    </span>
                  }
                />
              </div>
            );
          })()}
          <DialogFooter className="mt-3">
            <Button variant="outline" onClick={() => setConfirmId(null)} data-testid="button-cancel-confirm">
              Cancel
            </Button>
            <Button
              onClick={doConfirm}
              disabled={!!target && mutationPendingId === target.id}
              data-testid="button-confirm-lock"
            >
              {target && mutationPendingId === target.id ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
              )}
              Confirm & email guest
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject dialog */}
      <Dialog open={!!rejectId} onOpenChange={(o) => !o && setRejectId(null)}>
        <DialogContent className="sm:max-w-md" data-testid="dialog-reject-booking">
          <DialogHeader>
            <div className="text-eyebrow text-destructive mb-1.5">Reject booking</div>
            <DialogTitle className="tracking-tight">Reject this hold?</DialogTitle>
            <DialogDescription className="leading-relaxed">
              This marks the booking as rejected, removes the Google Calendar hold, and frees the
              slot. The guest is not auto-notified — follow up out-of-band if needed.
            </DialogDescription>
          </DialogHeader>
          {rejectTarget && (
            <div className="mt-2 rounded-md border border-card-border bg-background/40 divide-y divide-card-border text-sm">
              <Row label="Guest" value={`${rejectTarget.guest.firstName} ${rejectTarget.guest.lastName}`} />
              <Row label="Email" value={rejectTarget.guest.email} />
              <Row label="Space" value={spaceById(rejectTarget.spaceId).name} />
              <Row
                label="When"
                value={
                  <span className="font-mono text-xs tabular-nums">
                    {fmtTime12(new Date(rejectTarget.start))} →{" "}
                    {fmtTime12(new Date(rejectTarget.end))} · {fmtDay(new Date(rejectTarget.start))}
                  </span>
                }
              />
            </div>
          )}
          <DialogFooter className="mt-3">
            <Button variant="outline" onClick={() => setRejectId(null)} data-testid="button-cancel-reject">
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={doReject}
              disabled={!!rejectTarget && mutationPendingId === rejectTarget.id}
              data-testid="button-confirm-reject"
            >
              {rejectTarget && mutationPendingId === rejectTarget.id ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <ShieldX className="w-3.5 h-3.5 mr-1.5" />
              )}
              Reject booking
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Decline an out-of-hours request, with an optional note to the guest */}
      <Dialog
        open={!!declineId}
        onOpenChange={(o) => {
          if (!o) {
            setDeclineId(null);
            setDeclineReason("");
          }
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="dialog-decline-request">
          <DialogHeader>
            <div className="text-eyebrow text-destructive mb-1.5">
              Decline request
            </div>
            <DialogTitle className="tracking-tight">
              Decline this out-of-hours request?
            </DialogTitle>
            <DialogDescription className="leading-relaxed">
              {declineTarget?.paymentMethod === "card"
                ? "The card authorisation is released — the guest is never charged — the slot frees up, and they're emailed."
                : "The slot frees up and the guest is emailed. No payment was ever taken."}
            </DialogDescription>
          </DialogHeader>
          {declineTarget && (
            <div className="mt-2 rounded-md border border-card-border bg-background/40 divide-y divide-card-border text-sm">
              <Row
                label="Guest"
                value={`${declineTarget.guest.firstName} ${declineTarget.guest.lastName}`}
              />
              <Row label="Email" value={declineTarget.guest.email} />
              <Row label="Space" value={spaceById(declineTarget.spaceId).name} />
              <Row
                label="When"
                value={
                  <span className="font-mono text-xs tabular-nums">
                    {fmtTime12(new Date(declineTarget.start))} →{" "}
                    {fmtTime12(new Date(declineTarget.end))} ·{" "}
                    {fmtDay(new Date(declineTarget.start))}
                  </span>
                }
              />
            </div>
          )}
          <div className="mt-3">
            <Label className="text-xs font-medium mb-1.5 flex items-center gap-1.5">
              <span>Reason for the guest</span>
              <span className="text-muted-foreground text-[10px]">optional</span>
            </Label>
            <Textarea
              value={declineReason}
              onChange={(e) => setDeclineReason(e.target.value)}
              rows={3}
              maxLength={600}
              placeholder="e.g. We can't staff a 6am start that week — happy to host you any time from 8am if that works."
              className="resize-y min-h-[76px]"
              data-testid="input-decline-reason"
            />
            <div className="mt-1.5 flex items-start justify-between gap-3">
              <p className="text-[11px] text-muted-foreground leading-relaxed">
                Included in the email exactly as written. Leave blank to send the
                standard message.
              </p>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {declineReason.trim().length}/600
              </span>
            </div>
          </div>
          <DialogFooter className="mt-3">
            <Button
              variant="outline"
              onClick={() => {
                setDeclineId(null);
                setDeclineReason("");
              }}
              data-testid="button-cancel-decline"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={doDecline}
              disabled={!!declineTarget && mutationPendingId === declineTarget.id}
              data-testid="button-confirm-decline"
            >
              {declineTarget && mutationPendingId === declineTarget.id ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <ShieldX className="w-3.5 h-3.5 mr-1.5" />
              )}
              Decline &amp; notify guest
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Email-sent toast — reflects real vs simulated send */}
      {emailToast && (
        <div
          className={cn(
            "fixed bottom-6 right-6 z-50 max-w-sm rounded-md border bg-card shadow-lg p-4",
            emailToast.ok
              ? "border-primary/30"
              : "border-destructive/40"
          )}
          data-testid="toast-email-sent"
          data-email-mode={emailToast.mode}
          data-email-ok={emailToast.ok ? "true" : "false"}
        >
          <div className="flex items-start gap-3">
            <div className={cn("mt-0.5", emailToast.ok ? "text-primary" : "text-destructive")}>
              <Mail className="w-4 h-4" />
            </div>
            <div>
              <div
                className={cn(
                  "text-eyebrow mb-0.5",
                  emailToast.ok ? "text-primary" : "text-destructive"
                )}
              >
                {emailToast.ok
                  ? emailToast.mode === "live"
                    ? "Confirmation email sent"
                    : "Confirmation email simulated"
                  : "Email send failed"}
              </div>
              <div className="text-sm font-medium">Booking locked in</div>
              <p className="mt-1 text-xs text-muted-foreground">
                {emailToast.ok && emailToast.mode === "live" && (
                  <>
                    Resend delivered the confirmation to{" "}
                    <span className="font-mono">{emailToast.email}</span>.
                  </>
                )}
                {emailToast.ok && emailToast.mode === "simulation" && (
                  <>
                    Simulation only — set <span className="font-mono">RESEND_API_KEY</span> and{" "}
                    <span className="font-mono">RESEND_FROM_ADDRESS</span> to send a real email to{" "}
                    <span className="font-mono">{emailToast.email}</span>.
                  </>
                )}
                {!emailToast.ok && (
                  <>
                    Booking is locked in, but the email to{" "}
                    <span className="font-mono">{emailToast.email}</span> didn’t go through.
                    {emailToast.detail ? <> {emailToast.detail}</> : null}
                  </>
                )}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function KpiPill({ label, value, tone }: { label: string; value: number; tone: "ok" | "warn" }) {
  return (
    <div className="rounded-md border border-card-border bg-card px-3.5 py-2">
      <div className="text-eyebrow">{label}</div>
      <div className="flex items-baseline gap-1.5">
        <span className="font-mono text-2xl font-semibold tabular-nums" data-testid={`kpi-${label.toLowerCase()}`}>{value}</span>
        <span
          className={cn(
            "inline-block w-1.5 h-1.5 rounded-full",
            tone === "ok" ? "bg-primary" : "bg-amber-500"
          )}
        />
      </div>
    </div>
  );
}

// Manual-vetting checklist for a Lincoln Apartment stay request awaiting
// approval. The same checklist is in the owner alert email (so it's in front
// of the operator the moment the request lands), surfaced again here so it's
// sitting right next to the Approve/Decline buttons when they come back to
// act on it.
function StayVettingChecklist({ booking }: { booking: Booking }) {
  const stripeLink = booking.stripePaymentIntentId
    ? `https://dashboard.stripe.com/payments/${booking.stripePaymentIntentId}`
    : null;
  return (
    <div className="mb-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3.5 text-xs">
      <div className="flex items-center gap-1.5 font-medium text-amber-800 dark:text-amber-300">
        <AlertTriangle className="w-3.5 h-3.5" />
        Before you approve this stay
      </div>
      {booking.activityNote && (
        <div className="mt-2 rounded-sm bg-background/60 p-2.5 text-[11px] leading-relaxed">
          <span className="text-muted-foreground">Why they say they need it: </span>
          <span className="whitespace-pre-wrap">{booking.activityNote}</span>
        </div>
      )}
      <ul className="mt-2 space-y-1 text-[11px] leading-relaxed text-muted-foreground">
        <li>• Call or video-chat the guest — the single best signal there is.</li>
        <li>• Does their stated reason actually fit this length of stay?</li>
        <li>• Guest count ({booking.guestCount}) reasonable for a 2-bedroom apartment?</li>
        <li>• Google their name, email, and phone together.</li>
        <li>
          •{" "}
          {stripeLink ? (
            <a
              href={stripeLink}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-primary hover:underline"
            >
              Check the card's AVS/CVC match in Stripe
              <ExternalLink className="w-3 h-3" />
            </a>
          ) : (
            "Check the card's AVS/CVC match in Stripe before approving."
          )}
        </li>
      </ul>
    </div>
  );
}

function BookingRow({
  booking,
  now,
  actions,
}: {
  booking: Booking;
  now: Date;
  actions: React.ReactNode;
}) {
  const space = spaceById(booking.spaceId);
  const activity = activityById(booking.activityId);
  const start = new Date(booking.start);
  const end = new Date(booking.end);
  const slots = Math.round((end.getTime() - start.getTime()) / (30 * 60 * 1000));
  const breakdown = computePriceBreakdown({
    activity,
    slots,
    guestCount: booking.guestCount,
    alcohol: booking.alcohol,
    activityId: booking.activityId,
    addons: booking.addons,
    paymentMethod: booking.paymentMethod,
    promoCode: booking.promoCode ?? null,
    startIso: booking.start,
  });

  const isHeld = booking.status === "held";
  const isPending = booking.status === "pending";
  const holdActive = booking.holdActive !== false; // default true if missing
  const remainingMs = booking.holdExpiresAt ? Math.max(0, booking.holdExpiresAt - now.getTime()) : 0;
  const remainingMin = Math.floor(remainingMs / 60000);
  const remainingSec = Math.floor((remainingMs % 60000) / 1000);

  const isExpiringSoon = (isHeld || isPending) && holdActive && remainingMs > 0 && remainingMs < 5 * 60 * 1000;
  const isHoldExpired = (isHeld || isPending) && !holdActive;

  return (
    <div
      className="rounded-md border border-card-border bg-card p-4 lg:p-5 grid grid-cols-1 lg:grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 lg:gap-6"
      data-testid={`row-booking-${booking.id}`}
    >
      <div className="flex items-center gap-3">
        <span
          className="inline-block w-1 h-12 rounded-full"
          style={{ background: space.hex }}
          aria-hidden
        />
        <div>
          <div className="text-eyebrow flex items-center gap-2">
            {space.name} · {activity.name}
            {booking.source && booking.source !== "internal" && (
              <span className="font-mono text-[10px] text-muted-foreground/80">
                via {booking.source}
              </span>
            )}
          </div>
          <div className="font-medium tracking-tight">
            {booking.guest.firstName} {booking.guest.lastName}
          </div>
          <div className="text-xs text-muted-foreground font-mono">{booking.guest.email}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-1.5 text-sm">
        <span className="font-mono tabular-nums">
          {fmtTime12(start)} → {fmtTime12(end)}
        </span>
        <span className="text-muted-foreground">{fmtDay(start)}</span>
        <span className="font-mono tabular-nums text-muted-foreground">
          {slots * 0.5} hr · {fmtMoney(breakdown.total)}
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground">
          <Users className="w-3 h-3" />
          {booking.guestCount}
        </span>
        {booking.alcohol && (
          <span className="inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground">
            <Wine className="w-3 h-3" />
            alcohol
          </span>
        )}
        <span
          className={cn(
            "inline-flex items-center rounded-full border px-1.5 py-px text-[10px] font-mono",
            booking.paymentMethod === "card"
              ? booking.paidAt
                ? "border-primary/30 bg-primary/5 text-primary"
                : "border-amber-500/40 bg-amber-500/5 text-amber-700 dark:text-amber-300"
              : "border-card-border bg-background/50 text-muted-foreground"
          )}
          title={
            booking.paymentMethod === "card"
              ? booking.paidAt
                ? "Card paid via Stripe"
                : "Card pending Stripe charge"
              : "Zelle"
          }
        >
          {booking.paymentMethod === "card"
            ? booking.paidAt
              ? "card · paid"
              : "card · pending"
            : "zelle"}
        </span>
        {booking.addons.length > 0 && (
          <span
            className="inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground"
            title={booking.addons
              .map((a) => (a.priceType === "flat" ? a.name : `${a.name} × ${a.quantity}`))
              .join(", ")}
          >
            <ShoppingBag className="w-3 h-3" />
            {booking.addons.length} add-on{booking.addons.length === 1 ? "" : "s"}
          </span>
        )}
        {(isHeld || isPending) && holdActive && (
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[11px] border",
              isExpiringSoon
                ? "border-destructive/40 bg-destructive/10 text-destructive"
                : "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400"
            )}
          >
            <Clock className="w-3 h-3" />
            {remainingMs > 0
              ? `${String(remainingMin).padStart(2, "0")}:${String(remainingSec).padStart(2, "0")} hold`
              : "expiring"}
          </span>
        )}
        {isHoldExpired && (
          <span className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[11px] border border-muted-foreground/30 bg-muted/40 text-muted-foreground">
            <AlertTriangle className="w-3 h-3" />
            hold expired
          </span>
        )}
        {/* An out-of-hours request reads differently from a payment hold: the
            money hasn't moved and it's waiting on YOU, not on the guest. */}
        {booking.requiresApproval && !booking.approvedAt && (
          <span className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[11px] border border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-300">
            <AlertTriangle className="w-3 h-3" />
            needs your approval
          </span>
        )}
        {booking.requiresApproval && booking.cardAuthorizedAt && (
          <span className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[11px] border border-primary/30 bg-primary/5 text-primary">
            card authorised · not charged
          </span>
        )}
        {booking.requiresApproval && booking.approvedAt && booking.status !== "confirmed" && (
          <span className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[11px] border border-card-border bg-background/50 text-muted-foreground">
            approved · awaiting payment
          </span>
        )}
        {isPending && !booking.requiresApproval && (
          <span className="inline-flex items-center gap-1.5 rounded-sm px-1.5 py-0.5 font-mono text-[11px] border border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400">
            <AlertTriangle className="w-3 h-3" />
            awaiting payment
          </span>
        )}
        {/* What the guest said they're doing — w-full drops it onto its own
            line inside the wrapping badge row. Read it before confirming: it's
            how a party booked as a Production gets caught. */}
        {booking.activityNote && (
          <p className="w-full text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap border-l-2 border-card-border pl-2.5">
            {booking.activityNote}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 lg:justify-end">{actions}</div>
    </div>
  );
}

// ----- Insights (historical booking analytics) -----

const INSIGHT_WEB_COLOR = "#2F6F6A"; // teal — website/direct
const INSIGHT_EXT_COLOR = "#C08A2D"; // brass — external channels

function fmtIsoDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: NY_TZ,
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function monthLabel(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  if (!y || !mo) return m;
  const d = new Date(Date.UTC(y, mo - 1, 1));
  return `${d.toLocaleString("en-US", { month: "short", timeZone: "UTC" })} '${String(y).slice(2)}`;
}

function InsightStat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border border-card-border bg-card px-3 py-2.5">
      <div className="text-eyebrow text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tracking-tight tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground mt-0.5">{sub}</div>}
    </div>
  );
}

function InsightsLock({
  onSubmit,
  error,
}: {
  onSubmit: (pin: string) => void;
  error: string | null;
}) {
  const [pin, setPin] = useState("");
  return (
    <form
      className="max-w-sm mx-auto mt-8 rounded-md border border-card-border bg-card p-5 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (pin.trim()) onSubmit(pin.trim());
      }}
    >
      <div className="flex items-center gap-2">
        <Lock className="w-4 h-4 text-primary" aria-hidden />
        <div className="text-sm font-medium tracking-tight">Insights are locked</div>
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed">
        This tab is restricted. Enter the Insights PIN to view booking analytics.
      </p>
      <Input
        type="password"
        inputMode="numeric"
        autoFocus
        value={pin}
        onChange={(e) => setPin(e.target.value)}
        placeholder="Insights PIN"
        data-testid="input-insights-pin"
      />
      {error && <p className="text-xs text-destructive">{error}</p>}
      <Button type="submit" size="sm" disabled={!pin.trim()} data-testid="button-unlock-insights">
        Unlock
      </Button>
    </form>
  );
}

function InsightsPanel({
  insightsPin,
  setInsightsPin,
}: {
  insightsPin: string | null;
  setInsightsPin: (pin: string | null) => void;
}) {
  const [months, setMonths] = useState(12);
  const [metric, setMetric] = useState<"count" | "hours">("count");
  const { data, isLoading, isError, error } = useAdminAnalytics(
    months,
    insightsPin ?? undefined
  );

  // Show the lock screen until a PIN has been accepted. A wrong PIN comes back
  // as a query error — re-show the lock with the message so they can retry.
  if (!insightsPin || isError) {
    const msg =
      insightsPin && isError
        ? (error instanceof Error ? error.message : String(error)).replace(/^\d+:\s*/, "")
        : null;
    return <InsightsLock onSubmit={setInsightsPin} error={msg} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium tracking-tight">Booking insights</div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Real historical demand (website + external channels), bucketed in New York time.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1" data-testid="insights-lookback">
            {[6, 12, 24].map((m) => (
              <Button
                key={m}
                size="sm"
                variant={months === m ? "default" : "outline"}
                className="h-7 text-[11px]"
                onClick={() => setMonths(m)}
              >
                {m}mo
              </Button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            {(["count", "hours"] as const).map((m) => (
              <Button
                key={m}
                size="sm"
                variant={metric === m ? "default" : "outline"}
                className="h-7 text-[11px]"
                onClick={() => setMetric(m)}
              >
                {m === "count" ? "Bookings" : "Hours"}
              </Button>
            ))}
          </div>
        </div>
      </div>

      {isLoading ? (
        <div className="rounded-md border border-card-border bg-background/40 px-4 py-6 text-sm text-muted-foreground">
          Loading insights…
        </div>
      ) : !data || data.totals.sessions === 0 ? (
        <div className="rounded-md border border-card-border bg-background/40 px-4 py-6 text-sm text-muted-foreground">
          No bookings found in the last {months} months.
        </div>
      ) : (
        <InsightsContent data={data} metric={metric} />
      )}
    </div>
  );
}

function InsightsContent({
  data,
  metric,
}: {
  data: BookingAnalytics;
  metric: "count" | "hours";
}) {
  const isHours = metric === "hours";
  const metricVal = (b: { count: number; hours: number }) => (isHours ? b.hours : b.count);
  const unit = isHours ? "hrs" : "bookings";
  const busiest = [...data.byWeekday].sort((a, b) => metricVal(b) - metricVal(a))[0];
  const quietest = [...data.byWeekday].sort((a, b) => metricVal(a) - metricVal(b))[0];
  const avgLen =
    data.totals.sessions > 0 ? data.totals.hours / data.totals.sessions : 0;

  const weekdayData = data.byWeekday.map((b) => ({
    day: b.weekday.slice(0, 3),
    Website: isHours ? b.webHours : b.web,
    External: isHours ? b.externalHours : b.external,
  }));
  const monthData = data.byMonth.map((b) => ({
    label: monthLabel(b.month),
    Website: isHours ? b.webHours : b.web,
    External: isHours ? b.externalHours : b.external,
  }));

  return (
    <div className="space-y-5">
      {/* Summary tiles */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
        <InsightStat
          label="Sessions"
          value={String(data.totals.sessions)}
          sub={`${data.totals.hours} hrs · ${avgLen.toFixed(1)}h avg`}
        />
        <InsightStat
          label="Channels"
          value={`${data.totals.web} / ${data.totals.external}`}
          sub="website / external"
        />
        <InsightStat
          label={`Busiest day (${isHours ? "hrs" : "bookings"})`}
          value={busiest.weekday}
          sub={`${metricVal(busiest)} ${unit}`}
        />
        <InsightStat
          label={`Quietest day (${isHours ? "hrs" : "bookings"})`}
          value={quietest.weekday}
          sub={`${metricVal(quietest)} ${unit}`}
        />
      </div>

      {/* By weekday */}
      <div className="rounded-md border border-card-border bg-card p-3">
        <div className="text-eyebrow mb-2">
          {metric === "count" ? "Bookings" : "Hours booked"} by day of week
        </div>
        <div style={{ width: "100%", height: 260 }}>
          <ResponsiveContainer>
            <BarChart data={weekdayData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.12} vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 12 }} stroke="currentColor" opacity={0.6} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} stroke="currentColor" opacity={0.6} />
              <RTooltip
                contentStyle={{ fontSize: 12, borderRadius: 8 }}
                cursor={{ fill: "currentColor", opacity: 0.05 }}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="Website" stackId="a" fill={INSIGHT_WEB_COLOR} />
              <Bar dataKey="External" stackId="a" fill={INSIGHT_EXT_COLOR} radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* By month */}
      <div className="rounded-md border border-card-border bg-card p-3">
        <div className="text-eyebrow mb-2">
          {metric === "count" ? "Bookings" : "Hours booked"} by month
        </div>
        <div style={{ width: "100%", height: 240 }}>
          <ResponsiveContainer>
            <BarChart data={monthData} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.12} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} stroke="currentColor" opacity={0.6} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} stroke="currentColor" opacity={0.6} />
              <RTooltip
                contentStyle={{ fontSize: 12, borderRadius: 8 }}
                cursor={{ fill: "currentColor", opacity: 0.05 }}
              />
              <Bar dataKey="Website" stackId="a" fill={INSIGHT_WEB_COLOR} />
              <Bar dataKey="External" stackId="a" fill={INSIGHT_EXT_COLOR} radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* By studio */}
      <div className="rounded-md border border-card-border bg-card p-3">
        <div className="text-eyebrow mb-2.5">By studio</div>
        <div className="space-y-1.5">
          {data.byStudio.map((s) => {
            const studioVal = (x: { count: number; hours: number }) =>
              isHours ? x.hours : x.count;
            const max = Math.max(...data.byStudio.map(studioVal), 1);
            const name = spaceById(s.spaceId as Booking["spaceId"])?.name ?? s.spaceId;
            return (
              <div key={s.spaceId} className="flex items-center gap-2 text-xs">
                <div className="w-28 shrink-0 truncate">{name}</div>
                <div className="flex-1 h-4 rounded-sm bg-muted/40 overflow-hidden">
                  <div
                    className="h-full rounded-sm"
                    style={{ width: `${(studioVal(s) / max) * 100}%`, background: INSIGHT_WEB_COLOR }}
                  />
                </div>
                <div className="w-24 shrink-0 text-right font-mono tabular-nums text-muted-foreground">
                  {s.count} · {s.hours}h
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Coverage + caveats */}
      <div className="rounded-md border border-card-border bg-background/40 px-3 py-2.5 text-[11px] text-muted-foreground leading-relaxed">
        <div>
          Window: {fmtIsoDate(data.rangeStart)} – {fmtIsoDate(data.rangeEnd)} (past bookings only).
          Data actually begins: website {fmtIsoDate(data.coverage.earliestInternal)}, external{" "}
          {fmtIsoDate(data.coverage.earliestExternal)}.
        </div>
        <div className="mt-1">
          Excludes 30-min buffer blocks and multi-day calendar holds. Website = direct
          bookings; external = Peerspace/Giggster via Google Calendar.
        </div>
        {data.warnings.length > 0 && (
          <div className="mt-1 text-amber-700">
            {data.warnings.map((w, i) => (
              <div key={i}>⚠ {w}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// Bucket key for a booking instant by its New York calendar day, so the
// overview groups bookings the same way the studio (and Google Calendar) sees
// them — not by the admin browser's local day.
function nyDayKey(d: Date): string {
  const p = nyParts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

function CalendarPreview({ bookings }: { bookings: Booking[] }) {
  // Show next 14 NY days: rows = days, columns = spaces; cells show count + bars
  const today = useMemo(() => {
    const p = nyParts(new Date());
    return nyWallToUtc(p.year, p.month - 1, p.day, 0, 0);
  }, []);
  const days: Date[] = useMemo(() => {
    const p = nyParts(today);
    const arr: Date[] = [];
    for (let i = 0; i < 14; i++) {
      arr.push(nyWallToUtc(p.year, p.month - 1, p.day + i, 0, 0));
    }
    return arr;
  }, [today]);

  const bookingsByDayAndSpace = useMemo(() => {
    const m = new Map<string, Booking[]>();
    for (const b of bookings) {
      const key = `${nyDayKey(new Date(b.start))}|${b.spaceId}`;
      const arr = m.get(key) ?? [];
      arr.push(b);
      m.set(key, arr);
    }
    return m;
  }, [bookings]);

  return (
    <div className="space-y-4">
      <div className="rounded-md border border-card-border bg-card overflow-hidden">
        <div className="px-4 py-3 border-b border-card-border flex items-center justify-between">
          <div>
            <div className="text-eyebrow">Next 14 days</div>
            <div className="text-sm font-medium">Calendar overview by space</div>
          </div>
          <div className="text-xs text-muted-foreground hidden md:block">
            One row per space. Each block represents a booking. In production, this view reads
            directly from Google Calendar (one calendar per space).
          </div>
        </div>

        <div className="grid" style={{ gridTemplateColumns: "180px repeat(14, minmax(0, 1fr))" }}>
          {/* header */}
          <div className="text-eyebrow p-2 border-b border-card-border bg-background/40">Space</div>
          {days.map((d) => (
            <div
              key={`h-${d.toISOString()}`}
              className="border-b border-l border-card-border bg-background/40 px-1 py-2 text-center"
            >
              <div className="text-eyebrow">{d.toLocaleDateString("en-US", { timeZone: NY_TZ, weekday: "short" })}</div>
              <div className="text-xs font-mono tabular-nums">
                {d.toLocaleDateString("en-US", { timeZone: NY_TZ, month: "numeric", day: "numeric" })}
              </div>
            </div>
          ))}

          {/* rows */}
          {SPACES.map((space) => (
            <div key={space.id} className="contents">
              <div className="border-t border-card-border p-3 flex items-center gap-2">
                <span
                  className="inline-block w-2.5 h-2.5 rounded-sm"
                  style={{ background: space.hex }}
                  aria-hidden
                />
                <div>
                  <div className="text-sm font-medium tracking-tight">{space.name}</div>
                  <div className="text-[10px] font-mono text-muted-foreground">
                    cal · {space.id}
                  </div>
                </div>
              </div>
              {days.map((d) => {
                const list = bookingsByDayAndSpace.get(`${nyDayKey(d)}|${space.id}`) ?? [];
                const total = list.reduce((acc, b) => {
                  const slots = Math.round(
                    (new Date(b.end).getTime() - new Date(b.start).getTime()) / (30 * 60 * 1000)
                  );
                  return acc + slots;
                }, 0);
                const utilization = Math.min(1, total / 48);
                return (
                  <div
                    key={`${space.id}-${d.toISOString()}`}
                    className="border-t border-l border-card-border min-h-[64px] p-1.5 relative"
                    title={`${list.length} booking${list.length === 1 ? "" : "s"} · ${total / 2} hr`}
                  >
                    {list.length === 0 ? (
                      <span className="text-[10px] text-muted-foreground/50 font-mono">—</span>
                    ) : (
                      <>
                        <div className="absolute inset-x-1.5 top-1.5 flex flex-col gap-0.5">
                          {list.slice(0, 3).map((b) => {
                            const tone =
                              b.status === "confirmed"
                                ? "bg-primary/80 text-primary-foreground"
                                : "bg-amber-500/40 text-foreground";
                            return (
                              <div
                                key={b.id}
                                className={cn(
                                  "rounded-[3px] px-1 py-0.5 text-[10px] font-mono truncate",
                                  tone
                                )}
                                title={`${b.guest.firstName} ${b.guest.lastName} · ${activityById(b.activityId).name}`}
                              >
                                {fmtTime12(new Date(b.start))} {b.guest.firstName}
                              </div>
                            );
                          })}
                          {list.length > 3 && (
                            <div className="text-[10px] font-mono text-muted-foreground">
                              +{list.length - 3} more
                            </div>
                          )}
                        </div>
                        <div
                          className="absolute bottom-0 left-0 h-0.5 bg-primary/40"
                          style={{ width: `${utilization * 100}%` }}
                          aria-hidden
                        />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      {/* Integration callout */}
      <div className="rounded-md border border-dashed border-card-border bg-background/40 p-4 text-xs text-muted-foreground flex items-start gap-3">
        <ExternalLink className="w-3.5 h-3.5 mt-0.5 shrink-0" />
        <div>
          <span className="font-medium text-foreground">Integrations:</span> each space writes to its
          own Google Calendar (4 calendars total). Peerspace and Giggster events on those calendars
          are honored as blocked time. Confirmation emails are sent through Resend.
        </div>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="px-3.5 py-2.5 flex items-center justify-between gap-4">
      <span className="text-eyebrow">{label}</span>
      <span className="text-sm font-medium text-right">{value}</span>
    </div>
  );
}

// ----- Add-ons manager -----

function AddOnsManager() {
  const { data: addons, isLoading } = useAdminAddOns();
  const { create, update, remove } = useAddOnMutations();
  const { toast } = useToast();
  const [editing, setEditing] = useState<AddOnCatalogItem | null>(null);
  const [creating, setCreating] = useState(false);

  async function handleToggleActive(item: AddOnCatalogItem) {
    try {
      await update.mutateAsync({ id: item.id, patch: { active: !item.active } });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not update add-on.";
      toast({ title: "Could not update add-on", description: msg.replace(/^\d+:\s*/, ""), variant: "destructive" });
    }
  }

  async function handleDelete(item: AddOnCatalogItem) {
    if (
      !confirm(
        `Permanently delete "${item.name}"? This removes it from the catalog for good and cannot be undone. (Past bookings keep their own copy.) To just hide it from guests, use Deactivate instead.`
      )
    )
      return;
    try {
      await remove.mutateAsync(item.id);
      toast({ title: "Add-on deleted", description: `"${item.name}" was permanently removed.` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not delete add-on.";
      toast({ title: "Could not delete", description: msg.replace(/^\d+:\s*/, ""), variant: "destructive" });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium tracking-tight">Add-on catalog</div>
          <p className="text-xs text-muted-foreground mt-0.5">
            Manage the rentals guests can attach to a booking. Deactivating an item hides it without
            losing the price record on past bookings.
          </p>
        </div>
        <Button size="sm" onClick={() => setCreating(true)} data-testid="button-create-addon">
          <Plus className="w-3.5 h-3.5 mr-1.5" />
          New add-on
        </Button>
      </div>

      {isLoading ? (
        <div className="rounded-md border border-card-border bg-background/40 px-4 py-6 text-sm text-muted-foreground">
          Loading add-ons…
        </div>
      ) : !addons || addons.length === 0 ? (
        <EmptyState
          title="No add-ons yet"
          detail="Create your first add-on. Guests will see it on the booking page."
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {[...addons]
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
            .map((item) => (
            <div
              key={item.id}
              data-testid={`row-admin-addon-${item.id}`}
              className={cn(
                "flex gap-3 rounded-md border p-3",
                item.active ? "border-card-border bg-card" : "border-card-border/50 bg-background/40"
              )}
            >
              {item.imageUrl ? (
                <img
                  src={item.imageUrl}
                  alt=""
                  className={cn(
                    "w-16 h-16 rounded-sm object-cover flex-shrink-0",
                    !item.active && "opacity-50"
                  )}
                  loading="lazy"
                />
              ) : (
                <div className="w-16 h-16 rounded-sm bg-muted flex items-center justify-center flex-shrink-0">
                  <ImageOff className="w-4 h-4 text-muted-foreground" />
                </div>
              )}
              <div className="flex-1 min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="font-medium text-sm tracking-tight truncate">{item.name}</div>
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
                <div className="mt-1 flex items-center gap-2 text-[10px] font-mono text-muted-foreground">
                  {item.category ? (
                    <span className="px-1.5 py-0.5 rounded-sm border border-card-border">
                      {ADDON_CATEGORY_LABELS[item.category]}
                    </span>
                  ) : (
                    <span className="px-1.5 py-0.5 rounded-sm border border-card-border/60 text-muted-foreground/70">
                      Uncategorized
                    </span>
                  )}
                  {item.quantityAvailable != null && <span>qty {item.quantityAvailable}</span>}
                  <span
                    className={cn(
                      "px-1.5 py-0.5 rounded-sm border",
                      item.active
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-muted-foreground/30 bg-muted/40 text-muted-foreground"
                    )}
                  >
                    {item.active ? "active" : "inactive"}
                  </span>
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => setEditing(item)}
                    data-testid={`button-edit-addon-${item.id}`}
                  >
                    Edit
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-[11px]"
                    onClick={() => handleToggleActive(item)}
                    data-testid={`button-toggle-addon-${item.id}`}
                  >
                    {item.active ? (
                      <PowerOff className="w-3 h-3 mr-1" />
                    ) : (
                      <Power className="w-3 h-3 mr-1" />
                    )}
                    {item.active ? "Deactivate" : "Activate"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 text-[11px] text-destructive hover:text-destructive"
                    onClick={() => handleDelete(item)}
                    data-testid={`button-delete-addon-${item.id}`}
                  >
                    <Trash2 className="w-3 h-3 mr-1" />
                    Remove
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {(creating || editing) && (
        <AddOnEditor
          item={editing}
          onClose={() => {
            setCreating(false);
            setEditing(null);
          }}
          onSubmit={async (values) => {
            try {
              if (editing) {
                await update.mutateAsync({ id: editing.id, patch: values });
              } else {
                await create.mutateAsync(values);
              }
              setCreating(false);
              setEditing(null);
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Could not save add-on.";
              toast({ title: "Could not save", description: msg.replace(/^\d+:\s*/, ""), variant: "destructive" });
            }
          }}
          isSaving={create.isPending || update.isPending}
        />
      )}
    </div>
  );
}

function AddOnEditor({
  item,
  onClose,
  onSubmit,
  isSaving,
}: {
  item: AddOnCatalogItem | null;
  onClose: () => void;
  onSubmit: (values: CreateAddOnFields) => Promise<void>;
  isSaving: boolean;
}) {
  const [name, setName] = useState(item?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [price, setPrice] = useState<string>(item ? String(item.price) : "");
  const [priceType, setPriceType] = useState<"per_item" | "flat">(item?.priceType ?? "per_item");
  const [imageUrl, setImageUrl] = useState(item?.imageUrl ?? "");
  const [quantityAvailable, setQuantityAvailable] = useState<string>(
    item?.quantityAvailable != null ? String(item.quantityAvailable) : ""
  );
  const [category, setCategory] = useState<string>(item?.category ?? "");
  const [active, setActive] = useState(item?.active ?? true);

  const priceNum = parseFloat(price);
  const qtyNum = quantityAvailable.trim() === "" ? null : parseInt(quantityAvailable, 10);
  const isValid = name.trim().length > 0 && Number.isFinite(priceNum) && priceNum >= 0;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isValid) return;
    await onSubmit({
      name: name.trim(),
      description: description.trim() || null,
      price: priceNum,
      priceType,
      imageUrl: imageUrl.trim() || null,
      quantityAvailable: qtyNum,
      category: (category || null) as CreateAddOnFields["category"],
      active,
    });
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="dialog-addon-editor">
        <DialogHeader>
          <div className="text-eyebrow text-primary mb-1.5">
            {item ? "Edit add-on" : "New add-on"}
          </div>
          <DialogTitle className="tracking-tight">
            {item ? item.name : "Create a new add-on"}
          </DialogTitle>
          <DialogDescription className="leading-relaxed">
            Add-ons appear on the booking page. Pricing applies on top of the hourly room rate.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3" data-testid="form-addon-editor">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">Name</Label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. 10 Foldable Chairs"
              data-testid="input-addon-name"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Price (USD)</Label>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="45"
                className="font-mono"
                data-testid="input-addon-price"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Pricing</Label>
              <Select value={priceType} onValueChange={(v) => setPriceType(v as "per_item" | "flat")}>
                <SelectTrigger data-testid="select-addon-price-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="per_item">Per item</SelectItem>
                  <SelectItem value="flat">Flat fee</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">
                Quantity available <span className="text-muted-foreground text-[10px]">optional</span>
              </Label>
              <Input
                type="number"
                min="0"
                value={quantityAvailable}
                onChange={(e) => setQuantityAvailable(e.target.value)}
                placeholder="unlimited"
                className="font-mono"
                data-testid="input-addon-quantity"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Status</Label>
              <label className="flex items-center gap-2 rounded-md border border-card-border bg-card px-3 h-9 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={active}
                  onChange={(e) => setActive(e.target.checked)}
                  className="h-4 w-4 accent-primary"
                  data-testid="checkbox-addon-active"
                />
                <span>{active ? "Active" : "Inactive"}</span>
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">
              Category <span className="text-muted-foreground text-[10px]">shown as a tab on the booking page</span>
            </Label>
            <Select value={category || "none"} onValueChange={(v) => setCategory(v === "none" ? "" : v)}>
              <SelectTrigger data-testid="select-addon-category">
                <SelectValue placeholder="Uncategorized" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Uncategorized</SelectItem>
                {ADDON_CATEGORIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {ADDON_CATEGORY_LABELS[c]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">
              Image URL <span className="text-muted-foreground text-[10px]">optional</span>
            </Label>
            <Input
              value={imageUrl}
              onChange={(e) => setImageUrl(e.target.value)}
              placeholder="https://..."
              className="font-mono text-xs"
              data-testid="input-addon-image-url"
            />
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs font-medium">
              Description <span className="text-muted-foreground text-[10px]">optional</span>
            </Label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Short note shown to guests…"
              rows={2}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
              data-testid="textarea-addon-description"
            />
          </div>

          <DialogFooter className="mt-1">
            <Button type="button" variant="outline" onClick={onClose} data-testid="button-cancel-addon">
              Cancel
            </Button>
            <Button type="submit" disabled={!isValid || isSaving} data-testid="button-save-addon">
              {isSaving ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5 mr-1.5" />
              )}
              {item ? "Save changes" : "Create add-on"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="rounded-md border border-dashed border-card-border bg-background/40 px-6 py-12 text-center">
      <div className="text-base font-medium tracking-tight">{title}</div>
      <p className="mt-1.5 text-sm text-muted-foreground max-w-md mx-auto">{detail}</p>
    </div>
  );
}

// ----- Admin gate (PIN, in-memory only) -----

function AdminGate() {
  const { unlock } = useAdmin();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!pin.trim()) return;
    setSubmitting(true);
    setError(null);
    const ok = await unlock(pin.trim());
    setSubmitting(false);
    if (!ok) {
      setError("Incorrect PIN. Try again.");
      setPin("");
    }
  }

  return (
    <div className="max-w-[1280px] mx-auto px-5 lg:px-8 py-12 lg:py-20">
      <div className="max-w-md mx-auto">
        <div className="text-eyebrow mb-2 flex items-center gap-2">
          <KeyRound className="w-3 h-3" /> Operator console
        </div>
        <h1 className="text-xl lg:text-[1.875rem] font-semibold tracking-tight leading-[1.15]">
          Enter admin PIN
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Studio Clyx operators only. The PIN is set via the{" "}
          <span className="font-mono text-foreground">ADMIN_PIN</span> env var. In
          simulation mode the default PIN is{" "}
          <span className="font-mono text-foreground">0000</span>.
        </p>

        <form
          onSubmit={handleSubmit}
          className="mt-6 rounded-md border border-card-border bg-card p-5 space-y-3"
          data-testid="form-admin-gate"
        >
          <Input
            type="password"
            inputMode="numeric"
            autoFocus
            placeholder="••••"
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            data-testid="input-admin-pin"
            className="font-mono tracking-[0.3em] text-center text-base"
          />
          {error && (
            <div className="text-xs text-destructive font-medium" data-testid="text-admin-error">
              {error}
            </div>
          )}
          <Button
            type="submit"
            className="w-full"
            disabled={submitting || !pin.trim()}
            data-testid="button-admin-unlock"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
            ) : (
              <ShieldCheck className="w-4 h-4 mr-1.5" />
            )}
            Unlock console
          </Button>
        </form>

        <p className="mt-4 text-[11px] text-muted-foreground leading-relaxed">
          PIN state lives only in memory — not in localStorage, sessionStorage, or
          cookies. Refreshing the page locks the console again.
        </p>
      </div>
    </div>
  );
}

// ----- Integrations callout (server-driven simulation/live status) -----

function IntegrationsCallout({
  status,
  loading,
}: {
  status: IntegrationStatus | undefined;
  loading: boolean;
}) {
  if (loading || !status) {
    return (
      <div className="mb-5 rounded-md border border-dashed border-card-border bg-background/40 px-4 py-3 text-xs text-muted-foreground">
        Loading integration status…
      </div>
    );
  }

  const SPACE_LABELS: Record<string, string> = {
    "studio-1": "Studio 1",
    "studio-2": "Studio 2",
    "studio-3": "Studio 3",
    "lincoln-apartment": "Lincoln Apartment",
  };
  const liveSpaceLabels = status.google.detail
    .filter((d) => d.live)
    .map((d) => SPACE_LABELS[d.spaceId] ?? d.spaceId);
  const offlineSpaceLabels = status.google.detail
    .filter((d) => !d.live)
    .map((d) => SPACE_LABELS[d.spaceId] ?? d.spaceId);

  const googleDetail = status.google.credentialError
    ? `Service account JSON invalid: ${status.google.credentialError}. Set ${status.google.credentialEnv} to a single-line JSON.`
    : status.google.mode === "live"
    ? `Live — events post to all ${status.google.totalSpaces} space calendars.`
    : status.google.liveSpaces > 0
    ? `Live for ${status.google.liveSpaces}/${status.google.totalSpaces} spaces (${liveSpaceLabels.join(", ")}). Simulation for: ${offlineSpaceLabels.join(", ")}.`
    : !status.google.credentialConfigured
    ? `Set ${status.google.credentialEnv} (service account JSON) and per-space calendar IDs to go live.`
    : `Service account is set; missing per-space calendar IDs for: ${offlineSpaceLabels.join(", ")}.`;

  const items = [
    {
      key: "google",
      name: "Google Calendar",
      mode: status.google.mode,
      detail: googleDetail,
      env: [status.google.credentialEnv, ...status.google.detail.map((d) => d.envVar)],
    },
    {
      key: "resend",
      name: "Resend email",
      mode: status.resend.mode,
      detail:
        status.resend.mode === "live"
          ? "Live — confirmation emails delivered via Resend."
          : `Confirmation emails will deliver once ${status.resend.credentialEnv} and ${status.resend.fromEnv} are set.`,
      env: [status.resend.credentialEnv, status.resend.fromEnv],
    },
    {
      key: "admin",
      name: "Admin gate",
      mode: status.adminGate.mode,
      detail:
        status.adminGate.mode === "live"
          ? "Custom PIN configured via env var."
          : `Default PIN is 0000. Set ${status.adminGate.credentialEnv} to override.`,
      env: [status.adminGate.credentialEnv],
    },
  ] as const;

  const anySim = items.some((i) => i.mode === "simulation");

  return (
    <div
      className={cn(
        "mb-5 rounded-md border bg-card",
        anySim ? "border-amber-500/30" : "border-primary/30"
      )}
      data-testid="callout-integrations"
    >
      <div className="px-4 py-3 border-b border-card-border flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ActivityIcon className="w-3.5 h-3.5 text-muted-foreground" />
          <div className="text-eyebrow">Integrations</div>
          <span
            className={cn(
              "font-mono text-[10px] px-1.5 py-0.5 rounded-sm border",
              anySim
                ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                : "border-primary/40 bg-primary/10 text-primary"
            )}
            data-testid="text-integrations-mode"
          >
            {anySim ? "Simulation mode" : "Live"}
          </span>
        </div>
        <p className="text-[11px] text-muted-foreground hidden md:block">
          Status is read from the server. Set env vars to swap any service into live mode.
        </p>
      </div>
      <ul className="divide-y divide-card-border">
        {items.map((item) => (
          <li
            key={item.key}
            className="px-4 py-3 flex items-start justify-between gap-4 text-sm"
            data-testid={`integration-${item.key}`}
          >
            <div>
              <div className="font-medium tracking-tight">{item.name}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{item.detail}</div>
            </div>
            <div className="flex flex-col items-end gap-1">
              <span
                className={cn(
                  "font-mono text-[10px] px-1.5 py-0.5 rounded-sm border",
                  item.mode === "live"
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                )}
              >
                {item.mode}
              </span>
              <span className="font-mono text-[10px] text-muted-foreground text-right break-all max-w-[260px]">
                {item.env.join(", ")}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ----- Peerspace email Inbox -----

function fmtAgentTime(ms: number) {
  return new Date(ms).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

// Parse the Peerspace inquiry-details JSON stored on a conversation into a short
// one-line summary for the operator (and what the bot uses as context).
function inquirySummary(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as {
      listing?: string | null;
      dateTime?: string | null;
      attendees?: string | null;
    };
    const parts: string[] = [];
    if (d.listing) parts.push(d.listing);
    if (d.dateTime) parts.push(d.dateTime);
    if (d.attendees) parts.push(`${d.attendees} guests`);
    return parts.length ? parts.join(" · ") : null;
  } catch {
    return null;
  }
}

// A conversation needs a reply when the most recent message is from the guest
// (no outbound sent through the inbox after it).
function conversationNeedsReply(convo: AgentConversation): boolean {
  const last = convo.messages[convo.messages.length - 1];
  return last?.direction === "inbound";
}

function fmtRowTime(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-US", {
    timeZone: NY_TZ,
    hour: "numeric",
    minute: "2-digit",
  });
}

function InboxRow({
  convo,
  bookings,
  active,
  onClick,
}: {
  convo: AgentConversation;
  bookings: Booking[];
  active: boolean;
  onClick: () => void;
}) {
  const last = convo.messages[convo.messages.length - 1];
  const snippet =
    (last?.bodyText || "").replace(/\s+/g, " ").trim() || "(no message)";
  const booking = convo.bookingId
    ? bookings.find((b) => b.id === convo.bookingId)
    : undefined;
  const activity = booking ? activityById(booking.activityId).name : null;
  const when = booking ? fmtDay(new Date(booking.start)) : null;
  const space = booking ? spaceById(booking.spaceId) : undefined;
  const needsReply = conversationNeedsReply(convo);
  const meta = [activity, when].filter(Boolean).join(" · ");

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={`inbox-row-${convo.id}`}
      className={cn(
        "w-full text-left px-3 py-3 border-b border-card-border flex gap-2.5 hover:bg-muted/40 transition-colors",
        active && "bg-primary/5"
      )}
    >
      <div className="w-9 h-9 rounded-md bg-muted shrink-0 overflow-hidden flex items-center justify-center text-xs font-medium text-muted-foreground">
        {space?.image ? (
          <img src={space.image} alt="" className="w-full h-full object-cover" />
        ) : (
          (convo.guestName || convo.guestEmail || "?").charAt(0).toUpperCase()
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium truncate">
            {convo.guestName || convo.guestEmail || "Peerspace guest"}
          </span>
          <span className="text-[10px] text-muted-foreground shrink-0">
            {fmtRowTime(convo.updatedAt)}
          </span>
        </div>
        <div className="text-xs text-muted-foreground truncate">{snippet}</div>
        <div className="flex items-center gap-2 mt-1">
          {meta && (
            <span className="text-[10px] text-muted-foreground truncate">{meta}</span>
          )}
          {needsReply && (
            <span className="text-[10px] font-medium rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-300 px-1.5 py-0.5 shrink-0">
              Needs reply
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-eyebrow text-muted-foreground">{label}</div>
      <div className="text-sm whitespace-pre-line">{value}</div>
    </div>
  );
}

function BookingDetailsPanel({
  convo,
  bookings,
}: {
  convo: AgentConversation;
  bookings: Booking[];
}) {
  const booking = convo.bookingId
    ? bookings.find((b) => b.id === convo.bookingId)
    : undefined;

  let inquiry: { listing?: string; dateTime?: string; attendees?: string } | null =
    null;
  if (!booking && convo.inquiryDetails) {
    try {
      inquiry = JSON.parse(convo.inquiryDetails);
    } catch {
      inquiry = null;
    }
  }

  const statusLabel: Record<string, string> = {
    confirmed: "Confirmed",
    pending: "Pending",
    held: "On hold",
    rejected: "Cancelled / rejected",
  };

  return (
    <div className="p-4 space-y-4">
      <div className="text-sm font-semibold tracking-tight">Booking Details</div>
      {booking ? (
        <div className="space-y-3.5">
          <DetailRow
            label="Date & Time"
            value={`${fmtDayLong(new Date(booking.start))}\n${fmtTime12(
              new Date(booking.start)
            )} – ${fmtTime12(new Date(booking.end))}`}
          />
          <DetailRow
            label="Attendees"
            value={`${booking.guestCount} ${booking.guestCount === 1 ? "person" : "people"}`}
          />
          <DetailRow label="Activity" value={activityById(booking.activityId).name} />
          <DetailRow label="Alcohol" value={booking.alcohol ? "Yes" : "No"} />
          <DetailRow label="Space" value={spaceById(booking.spaceId).name} />
          <DetailRow
            label="Status"
            value={statusLabel[booking.status] ?? booking.status}
          />
        </div>
      ) : inquiry && (inquiry.listing || inquiry.dateTime || inquiry.attendees) ? (
        <div className="space-y-3.5">
          <div className="text-[11px] text-muted-foreground">
            No confirmed booking yet — showing the inquiry.
          </div>
          {inquiry.listing && <DetailRow label="Space" value={inquiry.listing} />}
          {inquiry.dateTime && (
            <DetailRow label="Date & Time" value={inquiry.dateTime} />
          )}
          {inquiry.attendees && (
            <DetailRow label="Attendees" value={inquiry.attendees} />
          )}
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">
          No booking linked to this conversation yet.
        </div>
      )}
      {convo.guestEmail && (
        <div className="pt-2 border-t border-card-border">
          <DetailRow label="Guest email" value={convo.guestEmail} />
        </div>
      )}
    </div>
  );
}

function InboxTab({
  conversations,
  loading,
  bookings,
}: {
  conversations: AgentConversation[];
  loading: boolean;
  bookings: Booking[];
}) {
  const sorted = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations]
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected =
    sorted.find((c) => c.id === selectedId) ?? sorted[0] ?? null;

  if (loading) {
    return (
      <div className="text-sm text-muted-foreground py-10 text-center">
        <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
        Loading inbox…
      </div>
    );
  }
  if (conversations.length === 0) {
    return (
      <div className="border rounded-xl p-10 text-center">
        <MessageSquare className="w-6 h-6 mx-auto mb-3 text-muted-foreground" />
        <p className="text-sm font-medium">No Peerspace messages yet</p>
        <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
          When a Peerspace notification email is forwarded in, it appears here.
          Open a conversation and click "Suggest a reply" to draft a response.
        </p>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr_340px] border border-card-border rounded-xl overflow-hidden lg:h-[640px]">
      {/* Left: conversation list */}
      <div className="lg:h-full overflow-y-auto max-h-[320px] lg:max-h-none border-b lg:border-b-0 lg:border-r border-card-border">
        <div className="px-4 py-3 border-b border-card-border bg-muted/30 sticky top-0 z-10">
          <div className="text-sm font-medium">
            Inbox{" "}
            <span className="text-muted-foreground font-mono text-xs">
              ({sorted.length})
            </span>
          </div>
        </div>
        {sorted.map((c) => (
          <InboxRow
            key={c.id}
            convo={c}
            bookings={bookings}
            active={c.id === selected?.id}
            onClick={() => setSelectedId(c.id)}
          />
        ))}
      </div>

      {/* Middle: selected conversation thread + reply/draft actions */}
      <div className="lg:h-full overflow-y-auto border-b lg:border-b-0 lg:border-r border-card-border bg-background">
        {selected ? (
          <ConversationCard convo={selected} />
        ) : (
          <div className="p-10 text-center text-sm text-muted-foreground">
            Select a conversation.
          </div>
        )}
      </div>

      {/* Right: booking details */}
      <div className="lg:h-full overflow-y-auto">
        {selected ? (
          <BookingDetailsPanel convo={selected} bookings={bookings} />
        ) : null}
      </div>
    </div>
  );
}

function ConversationCard({ convo }: { convo: AgentConversation }) {
  const actions = useAgentDraftActions();
  const suggest = useSuggestReply();
  const { toast } = useToast();

  const pendingDraft =
    [...convo.drafts].reverse().find((d) => d.status === "pending") ?? null;
  const sentDraft =
    [...convo.drafts].reverse().find((d) => d.status === "sent") ?? null;
  const errorDraft =
    [...convo.drafts].reverse().find((d) => d.status === "error") ?? null;

  const initial = pendingDraft
    ? pendingDraft.editedBody ?? pendingDraft.proposedBodyText ?? ""
    : "";
  const [text, setText] = useState(initial);
  // "Teach": add this answer to the knowledge base on approve. Default on for
  // novel (needs-human) questions, off for ones the bot already answered.
  const [teach, setTeach] = useState(Boolean(pendingDraft?.needsHuman));
  useEffect(() => {
    setText(
      pendingDraft
        ? pendingDraft.editedBody ?? pendingDraft.proposedBodyText ?? ""
        : ""
    );
    setTeach(Boolean(pendingDraft?.needsHuman));
    // Reset the editor whenever a different pending draft surfaces.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingDraft?.id]);

  const busy = actions.isPending || suggest.isPending;

  async function handleSuggest() {
    try {
      await suggest.mutateAsync(convo.id);
      toast({
        title: "Draft ready",
        description: "A suggested reply was generated below — edit before sending.",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not generate a reply.";
      toast({
        title: "Couldn't generate a reply",
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  async function run(action: "approve" | "reject" | "edit") {
    if (!pendingDraft) return;
    const proposed = pendingDraft.proposedBodyText ?? "";
    const edited = text.trim() && text !== proposed ? text : undefined;
    const editedBody =
      action === "edit"
        ? text.trim()
          ? text
          : undefined
        : edited;
    try {
      const r = await actions.mutateAsync({
        draftId: pendingDraft.id,
        action,
        editedBody,
        teach: action === "approve" ? teach : undefined,
      });
      if (action === "approve") {
        toast({
          title: r.simulated ? "Reply sent (simulation)" : "Reply sent",
          description:
            (r.simulated
              ? "Email isn't configured — the reply was logged, not sent."
              : "Your reply was sent back to the Peerspace thread.") +
            (r.taught ? " Added to the knowledge base." : ""),
        });
      } else if (action === "reject") {
        toast({ title: "Draft rejected", description: "Nothing was sent." });
      } else {
        toast({ title: "Edit saved" });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Could not ${action}.`;
      toast({
        title: `Could not ${action} draft`,
        description: msg.replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  return (
    <div className="flex flex-col min-h-full">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 bg-muted/30 border-b border-card-border">
        <div className="min-w-0">
          <div className="font-medium text-sm truncate">
            {convo.guestName || convo.guestEmail || "Peerspace guest"}
          </div>
          <div className="text-xs text-muted-foreground truncate">
            {convo.subject || "(no subject)"}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {pendingDraft?.needsHuman && (
            <span className="text-[10px] font-mono rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-300 px-2 py-0.5">
              needs you
            </span>
          )}
          {!pendingDraft && sentDraft?.autoSent && (
            <span className="text-[10px] font-mono rounded-full bg-sky-500/15 text-sky-700 dark:text-sky-300 px-2 py-0.5 inline-flex items-center gap-1">
              <Zap className="w-3 h-3" /> auto-sent
            </span>
          )}
          {convo.bookingId && (
            <span className="text-[10px] font-mono rounded-full bg-emerald-500/15 text-emerald-700 px-2 py-0.5">
              booking linked
            </span>
          )}
          <span className="text-[11px] text-muted-foreground">
            {fmtAgentTime(convo.updatedAt)}
          </span>
        </div>
      </div>

      {/* Inquiry context (listing · date · party size) */}
      {inquirySummary(convo.inquiryDetails) && (
        <div className="px-4 py-1.5 text-[11px] text-muted-foreground bg-muted/10 border-b truncate">
          📋 {inquirySummary(convo.inquiryDetails)}
        </div>
      )}

      {/* Thread */}
      <div className="px-4 py-3 space-y-3 flex-1">
        {convo.messages.map((m) => {
          const inbound = m.direction === "inbound";
          return (
            <div
              key={m.id}
              className={cn(
                "rounded-lg border px-3 py-2 text-sm whitespace-pre-wrap",
                inbound
                  ? "bg-background"
                  : "bg-primary/5 border-primary/20"
              )}
            >
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] font-medium text-muted-foreground">
                  {inbound
                    ? convo.guestName || m.fromAddress || "Guest"
                    : "Studio Clyx"}
                </span>
                <span className="text-[10px] text-muted-foreground">
                  {fmtAgentTime(m.createdAt)}
                </span>
              </div>
              {m.bodyText || (m.bodyHtml ? "(HTML message)" : "(empty)")}
            </div>
          );
        })}
      </div>

      {/* Draft / actions */}
      <div className="px-4 py-3 border-t bg-muted/20">
        {pendingDraft ? (
          <div className="space-y-2">
            {pendingDraft.needsHuman && (
              <div className="text-xs rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 px-3 py-2">
                <span className="font-medium">🟡 Needs you — novel question.</span>{" "}
                The bot wasn't confident the knowledge base covers this, so nothing
                was sent. Write the answer below.
                {pendingDraft.error ? (
                  <div className="mt-1 text-amber-700/90 dark:text-amber-400/90">
                    What it needs: {pendingDraft.error}
                  </div>
                ) : null}
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-eyebrow">
                {pendingDraft.needsHuman ? "Your reply" : "Proposed reply"}
              </span>
              <span className="text-[10px] font-mono text-muted-foreground">
                {pendingDraft.model || "draft"}
              </span>
            </div>
            <Textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={8}
              placeholder={
                pendingDraft.needsHuman ? "Write your reply to the guest…" : ""
              }
              className="text-sm"
              data-testid={`textarea-draft-${pendingDraft.id}`}
            />
            <div className="flex flex-wrap items-center gap-2 justify-between">
              <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={teach}
                  onChange={(e) => setTeach(e.target.checked)}
                  className="accent-current"
                />
                Add to knowledge base
              </label>
              <div className="flex flex-wrap gap-2 justify-end">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={handleSuggest}
                  data-testid={`button-regenerate-${convo.id}`}
                >
                  {suggest.isPending ? (
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
                  )}
                  Regenerate
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run("reject")}
                  data-testid={`button-reject-draft-${pendingDraft.id}`}
                >
                  <X className="w-3.5 h-3.5 mr-1.5" /> Reject
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => run("edit")}
                >
                  Save edit
                </Button>
                <Button
                  size="sm"
                  disabled={busy || !text.trim()}
                  onClick={() => run("approve")}
                  data-testid={`button-approve-draft-${pendingDraft.id}`}
                >
                  {busy ? (
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5 mr-1.5" />
                  )}
                  Approve &amp; send
                </Button>
              </div>
            </div>
          </div>
        ) : errorDraft ? (
          <div className="space-y-2">
            <div className="text-sm text-destructive flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                <div className="font-medium">Draft generation failed</div>
                <div className="text-xs text-muted-foreground break-all">
                  {errorDraft.error}
                </div>
              </div>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={handleSuggest}
              data-testid={`button-suggest-${convo.id}`}
            >
              {suggest.isPending ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
              )}
              Try again
            </Button>
          </div>
        ) : sentDraft ? (
          <div
            className={cn(
              "text-sm flex items-center gap-2",
              sentDraft.autoSent ? "text-sky-700 dark:text-sky-400" : "text-emerald-700"
            )}
          >
            {sentDraft.autoSent ? (
              <Zap className="w-4 h-4" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            {sentDraft.autoSent ? "Auto-sent by bot" : "Replied"}
            {sentDraft.sentAt ? ` · ${fmtAgentTime(sentDraft.sentAt)}` : ""}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              No draft yet. Ask the assistant to suggest a reply, then edit and send.
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={handleSuggest}
              data-testid={`button-suggest-${convo.id}`}
            >
              {suggest.isPending ? (
                <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
              ) : (
                <MessageSquare className="w-3.5 h-3.5 mr-1.5" />
              )}
              Suggest a reply
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ----- Agent knowledge base editor -----

function KnowledgeTab() {
  const { data, isLoading } = useAgentKnowledge();
  const { save, reset } = useAgentKnowledgeMutations();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  // Load the server text into the editor once (and after a reset swaps source).
  useEffect(() => {
    if (data && loadedFor !== data.source + ":" + data.text.length) {
      setText(data.text);
      setLoadedFor(data.source + ":" + data.text.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const dirty = data ? text !== data.text : false;
  const busy = save.isPending || reset.isPending;

  async function doSave() {
    try {
      await save.mutateAsync(text);
      toast({
        title: "Knowledge saved",
        description: "The bot will use it on the next message — no redeploy.",
      });
    } catch (err) {
      toast({
        title: "Could not save",
        description: (err instanceof Error ? err.message : "").replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  async function doReset() {
    if (
      !window.confirm(
        "Discard your saved edits and revert to the built-in default? This can't be undone."
      )
    )
      return;
    try {
      const r = await reset.mutateAsync();
      setLoadedFor(null); // force reload of the reverted text
      toast({
        title: "Reverted to default",
        description:
          r.source === "file"
            ? "Now using the built-in knowledge file."
            : "Default restored.",
      });
    } catch (err) {
      toast({
        title: "Could not reset",
        description: (err instanceof Error ? err.message : "").replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  if (isLoading) {
    return (
      <div className="text-sm text-muted-foreground py-10 text-center">
        <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
        Loading knowledge…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Agent knowledge base</h2>
          <p className="text-xs text-muted-foreground max-w-2xl mt-0.5">
            What the email bot uses to answer guests (spaces, lighting, pricing,
            FAQs, guardrails). Edit and save — it takes effect on the next message,
            no redeploy. Plain text / Markdown.
          </p>
        </div>
        <span className="text-[11px] font-mono text-muted-foreground">
          source: {data?.source ?? "none"}
          {dirty ? " · unsaved changes" : ""}
        </span>
      </div>

      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={26}
        spellCheck={false}
        className="font-mono text-xs leading-relaxed"
        data-testid="textarea-knowledge"
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          size="sm"
          variant="ghost"
          disabled={busy || data?.source !== "db"}
          onClick={doReset}
          title={
            data?.source === "db"
              ? "Discard saved edits, revert to the built-in default"
              : "Already using the built-in default"
          }
        >
          Revert to default
        </Button>
        <Button size="sm" disabled={busy || !dirty} onClick={doSave}>
          {busy ? (
            <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
          ) : null}
          Save knowledge
        </Button>
      </div>
    </div>
  );
}

// ----- Booking access-instruction templates editor -----

function InstructionsTab() {
  const { data, isLoading } = useAgentInstructions();
  const save = useSaveAgentInstructions();
  const { toast } = useToast();
  const [map, setMap] = useState<Record<string, string>>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (data && !loaded) {
      setMap({ ...(data.instructions ?? {}) });
      setLoaded(true);
    }
  }, [data, loaded]);

  const busy = save.isPending;

  async function doSave() {
    try {
      await save.mutateAsync(map);
      toast({
        title: "Access instructions saved",
        description: "The bot will send these on new bookings — no redeploy.",
      });
    } catch (err) {
      toast({
        title: "Could not save",
        description: (err instanceof Error ? err.message : "").replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  if (isLoading) {
    return (
      <div className="text-sm text-muted-foreground py-10 text-center">
        <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
        Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-sm font-semibold">Booking access instructions</h2>
        <p className="text-xs text-muted-foreground max-w-2xl mt-0.5">
          The exact entry instructions sent to a guest when they book — one set per
          space, sent regardless of the booking time so every guest enters the same
          way. These are stored privately in the database (never in the code), so
          it's safe to put door codes here.
        </p>
      </div>

      {BOOKING_INSTRUCTION_KEYS.map((key) => (
        <div key={key} className="space-y-1">
          <label className="text-xs font-medium">
            {BOOKING_INSTRUCTION_LABELS[key]}
          </label>
          <Textarea
            value={map[key] ?? ""}
            onChange={(e) => setMap((m) => ({ ...m, [key]: e.target.value }))}
            rows={8}
            placeholder="Paste the entry instructions (with codes) for this space/time…"
            className="text-sm"
            data-testid={`textarea-instructions-${key}`}
          />
        </div>
      ))}

      <div className="flex justify-end">
        <Button size="sm" disabled={busy} onClick={doSave}>
          {busy ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : null}
          Save instructions
        </Button>
      </div>
    </div>
  );
}

function StayPricingTab() {
  const { data, isLoading } = useStayPricing();
  const save = useSaveStayPricing();
  const { toast } = useToast();
  const [nightlyRate, setNightlyRate] = useState("");
  const [minNights, setMinNights] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (data && !loaded) {
      setNightlyRate(String(data.nightlyRate));
      setMinNights(String(data.minNights));
      setLoaded(true);
    }
  }, [data, loaded]);

  const rateNum = parseFloat(nightlyRate);
  const nightsNum = parseInt(minNights, 10);
  const isValid =
    Number.isFinite(rateNum) &&
    rateNum >= 1 &&
    Number.isInteger(nightsNum) &&
    nightsNum >= 1;

  const busy = save.isPending;

  async function doSave() {
    if (!isValid) return;
    try {
      await save.mutateAsync({ nightlyRate: rateNum, minNights: nightsNum });
      toast({
        title: "Stay pricing saved",
        description: "No redeploy needed — this takes effect immediately.",
      });
    } catch (err) {
      toast({
        title: "Could not save",
        description: (err instanceof Error ? err.message : "").replace(/^\d+:\s*/, ""),
        variant: "destructive",
      });
    }
  }

  if (isLoading) {
    return (
      <div className="text-sm text-muted-foreground py-10 text-center">
        <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
        Loading…
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-md">
      <div>
        <h2 className="text-sm font-semibold">Lincoln Apartment — monthly stay pricing</h2>
        <p className="text-xs text-muted-foreground max-w-2xl mt-0.5">
          The nightly rate and minimum stay length for booking the Lincoln Apartment
          as a monthly stay. This is pricing configuration only — there isn't a
          guest-facing "book a stay" flow live yet (no date-range picker, no
          stay-specific cancellation policy), so saving a rate here has no visible
          effect on the site until that's built.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label className="text-xs font-medium">Nightly rate (USD)</Label>
          <Input
            type="number"
            step="1"
            min="1"
            value={nightlyRate}
            onChange={(e) => setNightlyRate(e.target.value)}
            placeholder="150"
            className="font-mono"
            data-testid="input-stay-nightly-rate"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs font-medium">Minimum nights</Label>
          <Input
            type="number"
            step="1"
            min="1"
            value={minNights}
            onChange={(e) => setMinNights(e.target.value)}
            placeholder="30"
            className="font-mono"
            data-testid="input-stay-min-nights"
          />
        </div>
      </div>

      {Number.isFinite(rateNum) && Number.isInteger(nightsNum) && rateNum > 0 && nightsNum > 0 && (
        <p className="text-xs text-muted-foreground">
          A stay at the minimum length would total{" "}
          <span className="font-mono text-foreground">
            ${(rateNum * nightsNum).toLocaleString()}
          </span>{" "}
          before any card processing fee.
        </p>
      )}

      <div className="flex justify-end">
        <Button size="sm" disabled={busy || !isValid} onClick={doSave} data-testid="button-save-stay-pricing">
          {busy ? <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : null}
          Save pricing
        </Button>
      </div>
    </div>
  );
}
