import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import { AddOnCatalogItem, Booking, SpaceId } from "./booking-data";

// ----- Booking data context (server-backed) -----

export type ConfirmEmailResult = {
  ok: boolean;
  mode: "live" | "simulation";
  reason?: string;
  providerId?: string | null;
  status?: number;
  error?: string;
};

export type ConfirmResult = Booking & { email?: ConfirmEmailResult };

type BookingCtx = {
  bookings: Booking[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
  now: Date; // ticks every 30s for hold expiry display
  createHoldAsync: (
    input: CreateHoldClientInput
  ) => Promise<Booking & { _stripe?: StripeIntentResult }>;
  confirmPaymentAsync: (id: string) => Promise<ConfirmResult>;
  releaseHoldAsync: (id: string) => Promise<void>;
  rejectBookingAsync: (id: string) => Promise<void>;
  approveRequestAsync: (id: string) => Promise<void>;
  declineRequestAsync: (id: string, reason?: string) => Promise<void>;
  createHoldPending: boolean;
  mutationPendingId: string | null;
};

// Input shape sent to POST /api/bookings (server resolves add-on line totals).
export type CreateHoldClientInput = {
  spaceId: Booking["spaceId"];
  activityId: Booking["activityId"];
  start: string;
  end: string;
  // Only present (and only used server-side) for activityId "stay".
  checkInDate?: string;
  checkOutDate?: string;
  guest: Booking["guest"];
  guestCount: number;
  activityNote: string;
  alcohol: boolean;
  addons: { addOnId: string; quantity: number }[];
  // Card is the only method new bookings can be created with — the server
  // rejects anything else at the schema level. PaymentMethod (the broader
  // "zelle" | "card" union) still exists for DISPLAYING historical bookings.
  paymentMethod: "card";
  promoCode?: string;
};

export type StripeIntentResult = {
  ok: boolean;
  mode: "live" | "simulation";
  clientSecret?: string;
  publishableKey?: string;
  paymentIntentId?: string;
  amount?: number;
  baseTotal?: number;
  cardFeeAmount?: number;
  customerTotal?: number;
  reason?: string;
  error?: string;
};

export type StripeConfig = {
  mode: "live" | "simulation";
  publishableKey: string | null;
  feePercent: number;
  feeFixed: number;
};

const BookingContext = createContext<BookingCtx | null>(null);

const BOOKINGS_KEY = ["/api/bookings"] as const;
const ADMIN_BOOKINGS_KEY = ["/api/admin/bookings"] as const;

// Invalidate whichever bookings feed is active (public vs admin) after a change.
function invalidateBookings() {
  for (const key of [BOOKINGS_KEY, ADMIN_BOOKINGS_KEY]) {
    queryClient.invalidateQueries({ queryKey: key });
  }
}

export function BookingProvider({ children }: { children: React.ReactNode }) {
  const [now, setNow] = useState<Date>(new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { adminPin } = useAdminPinInternal();

  // Availability ALWAYS comes from the public feed (server strips PII from it).
  // This drives the guest scheduler, so it must never depend on the admin feed —
  // otherwise an admin-auth hiccup would blank the calendar and show every slot
  // as free. The admin dashboard pulls full records separately via
  // useAdminBookings().
  const query = useQuery<Booking[]>({
    queryKey: BOOKINGS_KEY,
    // Bookings drift over time (holds expire) so don't cache forever.
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });

  const [mutationPendingId, setMutationPendingId] = useState<string | null>(null);

  const createHoldMutation = useMutation({
    mutationFn: async (input: CreateHoldClientInput) => {
      const res = await apiRequest("POST", "/api/bookings", input);
      // For card bookings the server returns the synthetic booking with the
      // Stripe PaymentIntent details attached as `_stripe`. Zelle bookings
      // return the real booking row with no `_stripe` field.
      return (await res.json()) as Booking & { _stripe?: StripeIntentResult };
    },
    onSuccess: () => {
      invalidateBookings();
    },
  });

  const confirmMutation = useMutation({
    mutationFn: async (id: string) => {
      setMutationPendingId(id);
      const res = await apiRequest(
        "POST",
        `/api/bookings/${id}/confirm`,
        undefined,
        { headers: { "x-admin-pin": adminPin ?? "" } }
      );
      return (await res.json()) as ConfirmResult;
    },
    onSettled: () => {
      setMutationPendingId(null);
      invalidateBookings();
    },
  });

  const releaseMutation = useMutation({
    mutationFn: async (id: string) => {
      setMutationPendingId(id);
      await apiRequest("POST", `/api/bookings/${id}/release`, undefined, {
        headers: { "x-admin-pin": adminPin ?? "" },
      });
    },
    onSettled: () => {
      setMutationPendingId(null);
      invalidateBookings();
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async (id: string) => {
      setMutationPendingId(id);
      await apiRequest("POST", `/api/bookings/${id}/reject`, undefined, {
        headers: { "x-admin-pin": adminPin ?? "" },
      });
    },
    onSettled: () => {
      setMutationPendingId(null);
      invalidateBookings();
    },
  });

  // Out-of-hours request decisions. Approve captures the card authorisation (or
  // sends Zelle instructions); decline releases the authorisation and frees the
  // slot. Both surface the server's message so an expired authorisation is
  // visible rather than silent.
  const approveMutation = useMutation({
    mutationFn: async (id: string) => {
      setMutationPendingId(id);
      await apiRequest("POST", `/api/bookings/${id}/approve`, undefined, {
        headers: { "x-admin-pin": adminPin ?? "" },
      });
    },
    onSettled: () => {
      setMutationPendingId(null);
      invalidateBookings();
    },
  });

  const declineMutation = useMutation({
    mutationFn: async (args: { id: string; reason?: string }) => {
      setMutationPendingId(args.id);
      await apiRequest(
        "POST",
        `/api/bookings/${args.id}/decline`,
        args.reason ? { reason: args.reason } : undefined,
        { headers: { "x-admin-pin": adminPin ?? "" } }
      );
    },
    onSettled: () => {
      setMutationPendingId(null);
      invalidateBookings();
    },
  });

  const value = useMemo<BookingCtx>(
    () => ({
      bookings: query.data ?? [],
      isLoading: query.isLoading,
      isError: query.isError,
      refetch: () => {
        invalidateBookings();
      },
      now,
      createHoldAsync: (input) => createHoldMutation.mutateAsync(input),
      confirmPaymentAsync: (id) => confirmMutation.mutateAsync(id),
      releaseHoldAsync: async (id) => {
        await releaseMutation.mutateAsync(id);
      },
      rejectBookingAsync: async (id) => {
        await rejectMutation.mutateAsync(id);
      },
      approveRequestAsync: async (id) => {
        await approveMutation.mutateAsync(id);
      },
      declineRequestAsync: async (id, reason) => {
        await declineMutation.mutateAsync({ id, reason });
      },
      createHoldPending: createHoldMutation.isPending,
      mutationPendingId,
    }),
    [
      query.data,
      query.isLoading,
      query.isError,
      now,
      createHoldMutation,
      confirmMutation,
      releaseMutation,
      rejectMutation,
      approveMutation,
      declineMutation,
      mutationPendingId,
    ]
  );

  return <BookingContext.Provider value={value}>{children}</BookingContext.Provider>;
}

export function useBookings() {
  const ctx = useContext(BookingContext);
  if (!ctx) throw new Error("useBookings must be used within BookingProvider");
  return ctx;
}

export function useBookingsForSpace(spaceId: SpaceId) {
  const { bookings } = useBookings();
  return bookings.filter((b) => b.spaceId === spaceId);
}

// Full booking records (guest name, email, pricing) for the operator dashboard.
// PIN-gated; separate from the public availability feed used by the scheduler.
export function useAdminBookings() {
  const { adminPin } = useAdmin();
  return useQuery<Booking[]>({
    queryKey: ADMIN_BOOKINGS_KEY,
    enabled: !!adminPin,
    staleTime: 15_000,
    refetchInterval: adminPin ? 30_000 : false,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/bookings", undefined, {
        headers: { "x-admin-pin": adminPin ?? "" },
      });
      return (await res.json()) as Booking[];
    },
  });
}

// ----- Admin PIN context (in-memory only — no localStorage/sessionStorage/cookies) -----

type AdminCtx = {
  adminPin: string | null;
  isUnlocked: boolean;
  unlock: (pin: string) => Promise<boolean>;
  lock: () => void;
};

const AdminContext = createContext<AdminCtx | null>(null);

export function AdminProvider({ children }: { children: React.ReactNode }) {
  const [adminPin, setAdminPin] = useState<string | null>(null);

  const unlock = useCallback(async (pin: string) => {
    try {
      const res = await apiRequest("POST", "/api/admin/verify", { pin });
      const json = (await res.json()) as { ok: boolean };
      if (json.ok) {
        setAdminPin(pin);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }, []);

  const lock = useCallback(() => setAdminPin(null), []);

  const value = useMemo<AdminCtx>(
    () => ({ adminPin, isUnlocked: !!adminPin, unlock, lock }),
    [adminPin, unlock, lock]
  );

  return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
}

// Internal hook used by the BookingProvider so it can attach the PIN to admin
// mutations. Must run beneath AdminProvider — see App.tsx.
function useAdminPinInternal() {
  const ctx = useContext(AdminContext);
  return { adminPin: ctx?.adminPin ?? null };
}

export function useAdmin() {
  const ctx = useContext(AdminContext);
  if (!ctx) throw new Error("useAdmin must be used within AdminProvider");
  return ctx;
}

// ----- Add-on catalog hooks -----

const PUBLIC_ADDONS_KEY = ["/api/addons"] as const;
const ADMIN_ADDONS_KEY = ["/api/admin/addons"] as const;

export function usePublicAddOns() {
  return useQuery<AddOnCatalogItem[]>({
    queryKey: PUBLIC_ADDONS_KEY,
    staleTime: 60_000,
  });
}

export function useAdminAddOns() {
  const { adminPin } = useAdmin();
  return useQuery<AddOnCatalogItem[]>({
    queryKey: ADMIN_ADDONS_KEY,
    enabled: !!adminPin,
    staleTime: 15_000,
    queryFn: async () => {
      const res = await apiRequest("GET", "/api/admin/addons", undefined, {
        headers: { "x-admin-pin": adminPin ?? "" },
      });
      return (await res.json()) as AddOnCatalogItem[];
    },
  });
}

// ----- Booking analytics (admin Insights tab) -----
export interface AnalyticsWeekdayBucket {
  weekday: string;
  count: number;
  hours: number;
  web: number;
  external: number;
  webHours: number;
  externalHours: number;
}
export interface AnalyticsMonthBucket {
  month: string;
  count: number;
  hours: number;
  web: number;
  external: number;
  webHours: number;
  externalHours: number;
}
export interface AnalyticsStudioBucket {
  spaceId: string;
  count: number;
  hours: number;
}
export interface BookingAnalytics {
  lookbackMonths: number;
  generatedAt: string;
  rangeStart: string;
  rangeEnd: string;
  totals: { sessions: number; hours: number; web: number; external: number };
  coverage: { earliestInternal: string | null; earliestExternal: string | null };
  byWeekday: AnalyticsWeekdayBucket[];
  byMonth: AnalyticsMonthBucket[];
  byStudio: AnalyticsStudioBucket[];
  warnings: string[];
}

export function useAdminAnalytics(months: number, insightsPin?: string) {
  const { adminPin } = useAdmin();
  return useQuery<BookingAnalytics>({
    // insightsPin is part of the key so entering a new PIN refetches.
    queryKey: ["/api/admin/analytics", months, insightsPin ?? ""],
    enabled: !!adminPin && !!insightsPin,
    staleTime: 5 * 60_000,
    // Don't retry a wrong PIN (401) — surface it immediately.
    retry: false,
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        `/api/admin/analytics?months=${months}`,
        undefined,
        { headers: { "x-admin-pin": adminPin ?? "", "x-insights-pin": insightsPin ?? "" } }
      );
      return (await res.json()) as BookingAnalytics;
    },
  });
}

export type CreateAddOnFields = {
  name: string;
  description?: string | null;
  price: number;
  priceType: "per_item" | "flat";
  imageUrl?: string | null;
  quantityAvailable?: number | null;
  category?: import("./booking-data").AddOnCategory | null;
  active?: boolean;
};

export function useAddOnMutations() {
  const { adminPin } = useAdmin();
  const headers = { "x-admin-pin": adminPin ?? "" };

  const create = useMutation({
    mutationFn: async (input: CreateAddOnFields) => {
      const res = await apiRequest("POST", "/api/admin/addons", input, { headers });
      return (await res.json()) as AddOnCatalogItem;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ADMIN_ADDONS_KEY });
      queryClient.invalidateQueries({ queryKey: PUBLIC_ADDONS_KEY });
    },
  });

  const update = useMutation({
    mutationFn: async (args: { id: string; patch: Partial<CreateAddOnFields> }) => {
      const res = await apiRequest(
        "PATCH",
        `/api/admin/addons/${args.id}`,
        args.patch,
        { headers }
      );
      return (await res.json()) as AddOnCatalogItem;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ADMIN_ADDONS_KEY });
      queryClient.invalidateQueries({ queryKey: PUBLIC_ADDONS_KEY });
    },
  });

  const remove = useMutation({
    mutationFn: async (id: string) => {
      await apiRequest("DELETE", `/api/admin/addons/${id}`, undefined, { headers });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ADMIN_ADDONS_KEY });
      queryClient.invalidateQueries({ queryKey: PUBLIC_ADDONS_KEY });
    },
  });

  return { create, update, remove };
}

// ----- Stripe (card payments) -----

const STRIPE_CONFIG_KEY = ["/api/stripe/config"] as const;

export function useStripeConfig() {
  return useQuery<StripeConfig>({
    queryKey: STRIPE_CONFIG_KEY,
    // Stripe config is effectively static for a deploy; cache aggressively.
    staleTime: 5 * 60_000,
  });
}

// Public: current Lincoln Apartment stay pricing (nightly rate + minimum
// nights) for the booking page. The operator can change this anytime from the
// Lincoln Pricing admin tab, so this is cached more loosely than Stripe config.
const PUBLIC_STAY_PRICING_KEY = ["/api/stay-pricing"] as const;

export function usePublicStayPricing() {
  return useQuery<StayPricing>({
    queryKey: PUBLIC_STAY_PRICING_KEY,
    staleTime: 60_000,
  });
}

export async function fetchStripeIntentForBooking(
  bookingId: string
): Promise<StripeIntentResult> {
  const res = await apiRequest(
    "POST",
    `/api/bookings/${bookingId}/stripe/intent`,
    {}
  );
  return (await res.json()) as StripeIntentResult;
}

// ----- Peerspace email-reply agent (admin Inbox) -----

export type AgentMessage = {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  fromAddress?: string | null;
  toAddress?: string | null;
  subject?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  createdAt: number;
};

export type AgentDraft = {
  id: string;
  conversationId: string;
  inboundMessageId: string;
  proposedSubject?: string | null;
  proposedBodyText?: string | null;
  editedBody?: string | null;
  model?: string | null;
  status: "pending" | "approved" | "rejected" | "sent" | "error";
  needsHuman?: boolean;
  autoSent?: boolean;
  reviewedAt?: number | null;
  sentAt?: number | null;
  resendId?: string | null;
  error?: string | null;
  createdAt: number;
};

export type AgentConversation = {
  id: string;
  threadToken: string;
  peerspaceReplyTo?: string | null;
  guestName?: string | null;
  guestEmail?: string | null;
  bookingId?: string | null;
  subject?: string | null;
  status: "open" | "closed";
  inquiryDetails?: string | null;
  createdAt: number;
  updatedAt: number;
  messages: AgentMessage[];
  drafts: AgentDraft[];
};

const AGENT_CONVERSATIONS_KEY = ["/api/admin/agent/conversations"] as const;

export function useAgentConversations() {
  const { adminPin } = useAdmin();
  return useQuery<AgentConversation[]>({
    queryKey: AGENT_CONVERSATIONS_KEY,
    enabled: !!adminPin,
    staleTime: 10_000,
    // Light polling so newly-drafted replies show up without a manual refresh.
    refetchInterval: adminPin ? 30_000 : false,
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        "/api/admin/agent/conversations",
        undefined,
        { headers: { "x-admin-pin": adminPin ?? "" } }
      );
      return (await res.json()) as AgentConversation[];
    },
  });
}

export function useAgentDraftActions() {
  const { adminPin } = useAdmin();
  const headers = { "x-admin-pin": adminPin ?? "" };
  return useMutation({
    mutationFn: async (args: {
      draftId: string;
      action: "approve" | "reject" | "edit";
      editedBody?: string;
      teach?: boolean;
    }) => {
      const res = await apiRequest(
        "POST",
        `/api/admin/agent/drafts/${args.draftId}/action`,
        { action: args.action, editedBody: args.editedBody, teach: args.teach },
        { headers }
      );
      return (await res.json()) as { ok: boolean; simulated?: boolean; taught?: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: AGENT_CONVERSATIONS_KEY });
    },
  });
}

// On-demand: ask the assistant to (re)generate a draft reply for a conversation.
export function useSuggestReply() {
  const { adminPin } = useAdmin();
  const headers = { "x-admin-pin": adminPin ?? "" };
  return useMutation({
    mutationFn: async (conversationId: string) => {
      const res = await apiRequest(
        "POST",
        `/api/admin/agent/conversations/${conversationId}/suggest`,
        undefined,
        { headers }
      );
      return (await res.json()) as { ok: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: AGENT_CONVERSATIONS_KEY });
    },
  });
}

// ----- Agent knowledge base (admin Knowledge tab) -----

const AGENT_KNOWLEDGE_KEY = ["/api/admin/agent/knowledge"] as const;

export type AgentKnowledge = {
  text: string;
  source: "db" | "file" | null;
  fileDefaultAvailable: boolean;
};

export function useAgentKnowledge() {
  const { adminPin } = useAdmin();
  return useQuery<AgentKnowledge>({
    queryKey: AGENT_KNOWLEDGE_KEY,
    enabled: !!adminPin,
    staleTime: 30_000,
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        "/api/admin/agent/knowledge",
        undefined,
        { headers: { "x-admin-pin": adminPin ?? "" } }
      );
      return (await res.json()) as AgentKnowledge;
    },
  });
}

export function useAgentKnowledgeMutations() {
  const { adminPin } = useAdmin();
  const headers = { "x-admin-pin": adminPin ?? "" };
  const save = useMutation({
    mutationFn: async (text: string) => {
      const res = await apiRequest(
        "PUT",
        "/api/admin/agent/knowledge",
        { text },
        { headers }
      );
      return (await res.json()) as { ok: boolean; source: string };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: AGENT_KNOWLEDGE_KEY });
    },
  });
  const reset = useMutation({
    mutationFn: async () => {
      const res = await apiRequest(
        "DELETE",
        "/api/admin/agent/knowledge",
        undefined,
        { headers }
      );
      return (await res.json()) as { ok: boolean; source: string | null };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: AGENT_KNOWLEDGE_KEY });
    },
  });
  return { save, reset };
}

// ----- Booking entry-instruction templates (admin Access Instructions tab) -----

const AGENT_INSTRUCTIONS_KEY = ["/api/admin/agent/instructions"] as const;

export function useAgentInstructions() {
  const { adminPin } = useAdmin();
  return useQuery<{ instructions: Record<string, string> }>({
    queryKey: AGENT_INSTRUCTIONS_KEY,
    enabled: !!adminPin,
    staleTime: 30_000,
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        "/api/admin/agent/instructions",
        undefined,
        { headers: { "x-admin-pin": adminPin ?? "" } }
      );
      return (await res.json()) as { instructions: Record<string, string> };
    },
  });
}

export function useSaveAgentInstructions() {
  const { adminPin } = useAdmin();
  const headers = { "x-admin-pin": adminPin ?? "" };
  return useMutation({
    mutationFn: async (instructions: Record<string, string>) => {
      const res = await apiRequest(
        "PUT",
        "/api/admin/agent/instructions",
        { instructions },
        { headers }
      );
      return (await res.json()) as { ok: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: AGENT_INSTRUCTIONS_KEY });
    },
  });
}

// ----- Lincoln Apartment monthly-stay pricing (admin "Lincoln Pricing" tab) -----

export type StayPricing = { nightlyRate: number; minNights: number };

const STAY_PRICING_KEY = ["/api/admin/stay-pricing"] as const;

export function useStayPricing() {
  const { adminPin } = useAdmin();
  return useQuery<StayPricing>({
    queryKey: STAY_PRICING_KEY,
    enabled: !!adminPin,
    staleTime: 30_000,
    queryFn: async () => {
      const res = await apiRequest(
        "GET",
        "/api/admin/stay-pricing",
        undefined,
        { headers: { "x-admin-pin": adminPin ?? "" } }
      );
      return (await res.json()) as StayPricing;
    },
  });
}

export function useSaveStayPricing() {
  const { adminPin } = useAdmin();
  const headers = { "x-admin-pin": adminPin ?? "" };
  return useMutation({
    mutationFn: async (pricing: StayPricing) => {
      const res = await apiRequest(
        "PUT",
        "/api/admin/stay-pricing",
        pricing,
        { headers }
      );
      return (await res.json()) as { ok: boolean };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: STAY_PRICING_KEY });
    },
  });
}
