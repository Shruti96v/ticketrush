export type UserRole = 'user' | 'admin';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface EventSummary {
  id: string;
  title: string;
  description: string;
  venue: string;
  city: string;
  category: string;
  image_url: string | null;
  starts_at: string;
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
  total_seats: number;
  available_seats: number;
  min_price_cents: number;
  max_price_cents: number;
}

export interface SeatSection {
  id: string;
  name: string;
  priceCents: number;
  rowsCount: number;
  seatsPerRow: number;
  sortOrder: number;
}

export interface SeatItem {
  id: string;
  sectionId: string;
  rowLabel: string;
  seatNumber: number;
  label: string;
  priceCents: number;
  status: 'AVAILABLE' | 'RESERVED' | 'BOOKED';
  displayStatus: 'AVAILABLE' | 'HELD' | 'RESERVED' | 'BOOKED';
  heldByMe: boolean;
  holdId?: string;
}

export interface SeatMapResponse {
  eventId: string;
  eventTitle: string;
  cacheHit: boolean;
  summary: {
    total: number;
    available: number;
    held: number;
    reserved: number;
    booked: number;
  };
  sections: SeatSection[];
  seats: SeatItem[];
}

export interface HoldSession {
  holdId: string;
  eventId: string;
  seatIds: string[];
  expiresAt: string;
  ttlSeconds: number;
}

export interface Booking {
  id: string;
  booking_code: string;
  event_id: string;
  event_title: string;
  event_venue: string;
  event_city: string;
  event_starts_at: string;
  status: 'PENDING' | 'CONFIRMED' | 'EXPIRED' | 'CANCELLED';
  total_amount_cents: number;
  currency: string;
  razorpay_order_id: string | null;
  expires_at: string;
  confirmed_at: string | null;
  created_at: string;
  seats: Array<{
    seat_id: string;
    label: string;
    row_label: string;
    seat_number: number;
    price_cents: number;
    section_name: string;
  }>;
}

export interface AdminDashboard {
  totals: {
    totalEvents: number;
    totalBookings: number;
    confirmedBookings: number;
    pendingBookings: number;
    expiredBookings: number;
    totalRevenueCents: number;
    totalSeats: number;
    bookedSeats: number;
    overallOccupancyPct: number;
  };
  events: Array<{
    eventId: string;
    title: string;
    venue: string;
    city: string;
    startsAt: string;
    status: string;
    totalSeats: number;
    bookedSeats: number;
    reservedSeats: number;
    availableSeats: number;
    confirmedBookings: number;
    pendingBookings: number;
    revenueCents: number;
    occupancyPct: number;
  }>;
  recentBookings: Array<{
    id: string;
    booking_code: string;
    status: string;
    total_amount_cents: number;
    currency: string;
    created_at: string;
    event_title: string;
    user_name: string;
    user_email: string;
  }>;
  recentWebhooks: Array<{
    id: string;
    event_id: string;
    event_type: string;
    processing_status: string;
    created_at: string;
  }>;
}
