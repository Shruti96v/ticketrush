import { useEffect, useMemo, useState } from 'react';
import { api, formatINR } from '../api';
import type { Booking, HoldSession, SeatItem, SeatMapResponse } from '../types';

interface SeatMapProps {
  eventId: string;
  eventTitle: string;
  venueLine?: string;
  token: string | null;
  onRequireAuth: () => void;
  onBack: () => void;
  onBooked: (booking: Booking) => void;
}

function formatTimer(secondsLeft: number): string {
  const m = Math.floor(secondsLeft / 60);
  const s = secondsLeft % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function SeatMap({
  eventId,
  eventTitle,
  venueLine,
  token,
  onRequireAuth,
  onBack,
  onBooked,
}: SeatMapProps) {
  const [seatMap, setSeatMap] = useState<SeatMapResponse | null>(null);
  const [cacheHeader, setCacheHeader] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [hold, setHold] = useState<HoldSession | null>(null);
  const [pendingBooking, setPendingBooking] = useState<Booking | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadSeats = async () => {
    try {
      const res = await api.getSeats(eventId, token);
      setSeatMap(res.data);
      setCacheHeader(res.cacheHeader);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load seat map');
    }
  };

  useEffect(() => {
    loadSeats();
    const interval = setInterval(loadSeats, 5000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, token]);

  useEffect(() => {
    const expiryIso = pendingBooking?.expires_at || hold?.expiresAt;
    if (!expiryIso) {
      setSecondsLeft(0);
      return;
    }

    const tick = () => {
      const diff = Math.max(0, Math.floor((new Date(expiryIso).getTime() - Date.now()) / 1000));
      setSecondsLeft(diff);
      if (diff === 0 && (hold || pendingBooking)) {
        setHold(null);
        setPendingBooking(null);
        setNotice('Hold expired. Seats have been released.');
        loadSeats();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hold?.expiresAt, pendingBooking?.expires_at]);

  const seatsBySection = useMemo(() => {
    if (!seatMap) return [];
    return seatMap.sections.map((section) => {
      const secSeats = seatMap.seats.filter((s) => s.sectionId === section.id);
      const rowsMap = new Map<string, SeatItem[]>();
      for (const seat of secSeats) {
        if (!rowsMap.has(seat.rowLabel)) rowsMap.set(seat.rowLabel, []);
        rowsMap.get(seat.rowLabel)!.push(seat);
      }
      return {
        section,
        rows: Array.from(rowsMap.entries()).sort(([a], [b]) => a.localeCompare(b)),
      };
    });
  }, [seatMap]);

  const selectedSeats = useMemo(() => {
    if (!seatMap) return [];
    const target = new Set(hold ? hold.seatIds : selectedIds);
    return seatMap.seats.filter((s) => target.has(s.id));
  }, [seatMap, selectedIds, hold]);

  const totalCents = selectedSeats.reduce((sum, s) => sum + s.priceCents, 0);

  const toggleSeat = (seat: SeatItem) => {
    if (hold || pendingBooking) return;
    if (seat.displayStatus !== 'AVAILABLE') return;
    setError(null);
    setSelectedIds((prev) =>
      prev.includes(seat.id)
        ? prev.filter((id) => id !== seat.id)
        : prev.length >= 10
          ? prev
          : [...prev, seat.id]
    );
  };

  const handleHold = async () => {
    if (!token) {
      onRequireAuth();
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.holdSeats(eventId, selectedIds, token);
      setHold(res.data.hold);
      setNotice('Seats held for 5 minutes. Complete checkout before the timer runs out.');
      await loadSeats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not hold seats');
      await loadSeats();
    } finally {
      setBusy(false);
    }
  };

  const handleRelease = async () => {
    if (!token || !hold) return;
    setBusy(true);
    setError(null);
    try {
      await api.releaseHold(eventId, hold.holdId, token);
      setHold(null);
      setSelectedIds([]);
      setNotice('Hold released.');
      await loadSeats();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not release hold');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckout = async () => {
    if (!token || !hold) return;
    setBusy(true);
    setError(null);
    try {
      const bookRes = await api.createBooking(
        { eventId, holdId: hold.holdId },
        token,
        `ui-${hold.holdId}`
      );
      const booking = bookRes.data.booking;
      setPendingBooking(booking);

      const orderRes = await api.createPaymentOrder(booking.id, token);
      const payRes = await api.mockCompletePayment(booking.id, orderRes.data.orderId, token);

      setHold(null);
      setPendingBooking(null);
      setSelectedIds([]);
      await loadSeats();
      onBooked(payRes.data.booking);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed');
      await loadSeats();
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div className="back-row">
        <div>
          <button type="button" className="btn btn-ghost" onClick={onBack} style={{ paddingLeft: 0, marginBottom: '0.3rem' }}>
            ← All events
          </button>
          <h1 style={{ margin: 0, fontSize: '1.65rem', letterSpacing: '-0.03em' }}>{eventTitle}</h1>
          <p className="event-meta">
            {venueLine}
            {seatMap ? ` · ${seatMap.summary.available} of ${seatMap.summary.total} available` : ''}
          </p>
        </div>
        {cacheHeader && (
          <span className="subtle" style={{ whiteSpace: 'nowrap' }}>
            <span className="dot" style={{ display: 'inline-block', marginRight: 6 }} />
            Live · {cacheHeader.toLowerCase()}
          </span>
        )}
      </div>

      {error && <div className="banner banner-error" role="alert">{error}</div>}
      {notice && <div className="banner banner-success" role="status">{notice}</div>}

      <div className="seat-layout">
        <div className="card" style={{ padding: '1.75rem 1.25rem' }}>
          <div className="seat-stage">
            <svg className="seat-stage-arc" viewBox="0 0 360 18" fill="none" aria-hidden="true">
              <path d="M10 16C90 2 270 2 350 16" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
            <span>Stage</span>
          </div>

          {!seatMap ? (
            <p className="subtle" style={{ textAlign: 'center', padding: '2rem 0' }}>Loading seats…</p>
          ) : (
            seatsBySection.map(({ section, rows }) => (
              <div className="section-block" key={section.id}>
                <div className="section-header">
                  <span className="section-name">{section.name}</span>
                  <span className="subtle tabular">{formatINR(section.priceCents)}</span>
                </div>
                {rows.map(([rowLabel, rowSeats]) => (
                  <div className="seat-row" key={rowLabel}>
                    <span className="row-label">{rowLabel}</span>
                    {rowSeats.map((seat) => {
                      const isSelected = selectedIds.includes(seat.id);
                      const isDisabled = seat.displayStatus !== 'AVAILABLE' && !seat.heldByMe;
                      let cls = 'seat-btn tabular';
                      if (seat.heldByMe) cls += ' held-me';
                      else if (isSelected) cls += ' selected';
                      else if (seat.displayStatus === 'HELD') cls += ' held';
                      else if (seat.displayStatus === 'RESERVED') cls += ' reserved';
                      else if (seat.displayStatus === 'BOOKED') cls += ' booked';

                      return (
                        <button
                          key={seat.id}
                          type="button"
                          className={cls}
                          disabled={isDisabled || Boolean(hold && !seat.heldByMe)}
                          aria-pressed={isSelected || seat.heldByMe}
                          aria-label={`${seat.label}, ${formatINR(seat.priceCents)}, ${seat.heldByMe ? 'held by you' : seat.displayStatus.toLowerCase()}`}
                          onClick={() => toggleSeat(seat)}
                          title={`${seat.label} · ${formatINR(seat.priceCents)}`}
                        >
                          {seat.seatNumber}
                        </button>
                      );
                    })}
                    <span className="row-label">{rowLabel}</span>
                  </div>
                ))}
              </div>
            ))
          )}

          <div className="legend" aria-label="Seat status legend">
            <span className="legend-item">
              <span className="legend-swatch" /> Available
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--ink)', borderColor: 'var(--ink)' }} /> Selected
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--held-me-bg)', borderColor: 'var(--held-me)' }} /> Your hold
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--held-bg)', borderColor: 'var(--held-border)' }} /> Held
            </span>
            <span className="legend-item">
              <span className="legend-swatch" style={{ background: 'var(--surface-subtle)', borderColor: 'transparent' }} /> Sold
            </span>
          </div>
        </div>

        <aside className="card summary-panel">
          <h2 style={{ margin: '0 0 1rem', fontSize: '1.05rem', letterSpacing: '-0.02em' }}>Summary</h2>

          {hold && (
            <div className="summary-timer">
              <span>Hold expires in</span>
              <span className="countdown tabular">{formatTimer(secondsLeft)}</span>
            </div>
          )}

          {selectedSeats.length === 0 ? (
            <p className="event-meta" style={{ marginBottom: '1.25rem' }}>
              Select seats on the map to continue. Up to 10 seats per order.
            </p>
          ) : (
            <>
              <ul className="summary-list">
                {selectedSeats.map((s) => (
                  <li key={s.id}>
                    <span>{s.label}</span>
                    <span className="muted tabular">{formatINR(s.priceCents)}</span>
                  </li>
                ))}
              </ul>
              <div className="summary-total">
                <span className="muted">Total</span>
                <strong className="tabular">{formatINR(totalCents)}</strong>
              </div>
            </>
          )}

          {!hold ? (
            <button
              type="button"
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={selectedIds.length === 0 || busy}
              onClick={handleHold}
            >
              {busy ? 'Holding seats…' : token ? 'Hold seats for 5 min' : 'Sign in to continue'}
            </button>
          ) : (
            <div className="form-stack">
              <button
                type="button"
                className="btn btn-primary btn-lg"
                style={{ width: '100%' }}
                disabled={busy}
                onClick={handleCheckout}
              >
                {busy ? 'Confirming…' : `Pay ${formatINR(totalCents)}`}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ width: '100%' }}
                disabled={busy}
                onClick={handleRelease}
              >
                Release hold
              </button>
            </div>
          )}

          <p className="subtle" style={{ marginTop: '0.9rem', marginBottom: 0, textAlign: 'center' }}>
            Test mode checkout · No real charge
          </p>
        </aside>
      </div>
    </section>
  );
}
