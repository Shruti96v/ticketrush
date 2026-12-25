import type {
  AdminDashboard,
  Booking,
  EventSummary,
  HoldSession,
  SeatMapResponse,
  User,
} from './types';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:4000/api/v1';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<{ data: T; cacheHeader: string | null }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) {
    const err = body?.error || {};
    throw new ApiError(
      err.message || `Request failed (${res.status})`,
      res.status,
      err.code || 'REQUEST_FAILED'
    );
  }

  return { data: body.data as T, cacheHeader: res.headers.get('X-Cache') };
}

export const api = {
  signup: (payload: { name: string; email: string; password: string }) =>
    request<{ token: string; user: User }>('/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: User }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: (token: string) => request<{ user: User }>('/auth/me', {}, token),

  listEvents: (params?: { search?: string; city?: string; category?: string }, token?: string | null) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set('search', params.search);
    if (params?.city) qs.set('city', params.city);
    if (params?.category) qs.set('category', params.category);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ events: EventSummary[] }>(`/events${suffix}`, {}, token);
  },

  getSeats: (eventId: string, token?: string | null) =>
    request<SeatMapResponse>(`/events/${eventId}/seats`, {}, token),

  holdSeats: (eventId: string, seatIds: string[], token: string) =>
    request<{
      hold: HoldSession;
      seats: Array<{ id: string; label: string; priceCents: number }>;
      totalAmountCents: number;
    }>(
      `/events/${eventId}/holds`,
      { method: 'POST', body: JSON.stringify({ seatIds }) },
      token
    ),

  releaseHold: (eventId: string, holdId: string, token: string) =>
    request<{ released: boolean }>(
      `/events/${eventId}/holds/${holdId}`,
      { method: 'DELETE' },
      token
    ),

  createBooking: (
    payload: { eventId: string; holdId?: string; seatIds?: string[] },
    token: string,
    idempotencyKey?: string
  ) =>
    request<{ booking: Booking; idempotentReplay: boolean }>(
      '/bookings',
      {
        method: 'POST',
        body: JSON.stringify(payload),
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      },
      token
    ),

  listMyBookings: (token: string) =>
    request<{ bookings: Booking[] }>('/bookings/me', {}, token),

  cancelBooking: (bookingId: string, token: string) =>
    request<{ booking: Booking }>(`/bookings/${bookingId}/cancel`, { method: 'POST' }, token),

  createPaymentOrder: (bookingId: string, token: string) =>
    request<{
      bookingId: string;
      bookingCode: string;
      orderId: string;
      amountCents: number;
      currency: string;
      keyId: string;
      mockMode: boolean;
      expiresAt: string;
    }>(
      '/payments/create-order',
      { method: 'POST', body: JSON.stringify({ bookingId }) },
      token
    ),

  mockCompletePayment: (bookingId: string, razorpayOrderId: string, token: string) =>
    request<{ booking: Booking; razorpayPaymentId: string; mock: boolean }>(
      '/payments/mock-complete',
      { method: 'POST', body: JSON.stringify({ bookingId, razorpayOrderId }) },
      token
    ),

  createEvent: (
    payload: {
      title: string;
      description: string;
      venue: string;
      city: string;
      category: string;
      startsAt: string;
      sections: Array<{
        name: string;
        priceCents: number;
        rowsCount: number;
        seatsPerRow: number;
      }>;
    },
    token: string
  ) =>
    request<{ event: EventSummary; totalSeatsCreated: number }>(
      '/events',
      { method: 'POST', body: JSON.stringify(payload) },
      token
    ),

  getAdminDashboard: (token: string) =>
    request<AdminDashboard>('/admin/dashboard', {}, token),
};

export function formatINR(cents: number): string {
  return `₹${(cents / 100).toLocaleString('en-IN', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
