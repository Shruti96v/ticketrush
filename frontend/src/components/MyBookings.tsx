import { useEffect, useState } from 'react';
import { api, formatDate, formatINR } from '../api';
import type { Booking } from '../types';

interface MyBookingsProps {
  token: string;
}

export function MyBookings({ token }: MyBookingsProps) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listMyBookings(token);
      setBookings(res.data.bookings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bookings');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleCancel = async (bookingId: string) => {
    try {
      await api.cancelBooking(bookingId, token);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel booking');
    }
  };

  return (
    <section>
      <div style={{ marginBottom: '1.75rem' }}>
        <h1 style={{ margin: '0 0 0.3rem', fontSize: '1.75rem', letterSpacing: '-0.03em' }}>Bookings</h1>
        <p className="event-meta">Your tickets and active seat holds.</p>
      </div>

      {error && <div className="banner banner-error" role="alert">{error}</div>}

      {loading ? (
        <div className="empty-state">Loading bookings…</div>
      ) : bookings.length === 0 ? (
        <div className="empty-state">No bookings yet. Select an event to reserve seats.</div>
      ) : (
        <div className="booking-list">
          {bookings.map((b) => (
            <div className="card booking-row" key={b.id}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', marginBottom: '0.4rem' }}>
                  <span className={`status-badge status-${b.status.toLowerCase()}`}>{b.status}</span>
                  <span className="subtle tabular">#{b.booking_code}</span>
                </div>
                <h2 style={{ margin: '0 0 0.2rem', fontSize: '1.05rem', letterSpacing: '-0.02em' }}>
                  {b.event_title}
                </h2>
                <p className="event-meta">
                  {b.event_venue}, {b.event_city} · {formatDate(b.event_starts_at)}
                </p>
                <div className="seat-tags">
                  {b.seats.map((s) => (
                    <span className="seat-tag" key={s.seat_id}>{s.label}</span>
                  ))}
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '1.15rem', fontWeight: 700, letterSpacing: '-0.02em' }} className="tabular">
                  {formatINR(b.total_amount_cents)}
                </div>
                <div className="subtle" style={{ marginTop: '0.2rem' }}>{formatDate(b.created_at)}</div>
                {b.status === 'PENDING' && (
                  <button
                    type="button"
                    className="btn btn-danger-ghost"
                    style={{ marginTop: '0.65rem' }}
                    onClick={() => handleCancel(b.id)}
                  >
                    Cancel hold
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
