import { FormEvent, useEffect, useState } from 'react';
import { api, formatDate, formatINR } from '../api';
import type { AdminDashboard as AdminDashboardData } from '../types';

interface AdminDashboardProps {
  token: string;
  onEventCreated: () => void;
}

export function AdminDashboard({ token, onEventCreated }: AdminDashboardProps) {
  const [data, setData] = useState<AdminDashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [title, setTitle] = useState('');
  const [venue, setVenue] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [category, setCategory] = useState('Concert');
  const [description, setDescription] = useState('');
  const [startsAt, setStartsAt] = useState(
    new Date(Date.now() + 21 * 86400_000).toISOString().slice(0, 16)
  );
  const [vipPrice, setVipPrice] = useState(2999);
  const [stdPrice, setStdPrice] = useState(1199);

  const load = async () => {
    try {
      const res = await api.getAdminDashboard(token);
      setData(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load analytics');
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const handleCreateEvent = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.createEvent(
        {
          title,
          description,
          venue,
          city,
          category,
          startsAt: new Date(startsAt).toISOString(),
          sections: [
            { name: 'VIP', priceCents: Math.round(vipPrice * 100), rowsCount: 2, seatsPerRow: 6 },
            { name: 'Standard', priceCents: Math.round(stdPrice * 100), rowsCount: 3, seatsPerRow: 8 },
          ],
        },
        token
      );
      setNotice(`Published "${res.data.event.title}" with ${res.data.totalSeatsCreated} seats.`);
      setTitle('');
      setVenue('');
      setDescription('');
      await load();
      onEventCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create event');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '1rem', marginBottom: '1.75rem' }}>
        <div>
          <h1 style={{ margin: '0 0 0.3rem', fontSize: '1.75rem', letterSpacing: '-0.03em' }}>Admin</h1>
          <p className="event-meta">Revenue, bookings, and seat occupancy across all events.</p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <div className="banner banner-error" role="alert">{error}</div>}
      {notice && <div className="banner banner-success" role="status">{notice}</div>}

      {data && (
        <>
          <div className="kpi-strip">
            <div className="kpi-cell">
              <p className="kpi-label">Revenue</p>
              <p className="kpi-value tabular">{formatINR(data.totals.totalRevenueCents)}</p>
            </div>
            <div className="kpi-cell">
              <p className="kpi-label">Confirmed bookings</p>
              <p className="kpi-value tabular">{data.totals.confirmedBookings}</p>
            </div>
            <div className="kpi-cell">
              <p className="kpi-label">Occupancy</p>
              <p className="kpi-value tabular">{data.totals.overallOccupancyPct}%</p>
            </div>
            <div className="kpi-cell">
              <p className="kpi-label">Pending / Expired</p>
              <p className="kpi-value tabular">
                {data.totals.pendingBookings} / {data.totals.expiredBookings}
              </p>
            </div>
          </div>

          <div className="card" style={{ marginBottom: '1.5rem' }}>
            <h2 id="event-perf-caption" style={{ margin: '0 0 1rem', fontSize: '1.02rem', letterSpacing: '-0.02em' }}>
              Events
            </h2>
            <div className="table-wrap" tabIndex={0} role="region" aria-labelledby="event-perf-caption">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Event</th>
                    <th scope="col">City</th>
                    <th scope="col">Confirmed</th>
                    <th scope="col">Sold / Total</th>
                    <th scope="col">Occupancy</th>
                    <th scope="col">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.map((ev) => (
                    <tr key={ev.eventId}>
                      <th scope="row" className="sticky-col">
                        <div>{ev.title}</div>
                        <div className="subtle" style={{ fontWeight: 400 }}>{formatDate(ev.startsAt)}</div>
                      </th>
                      <td className="muted">{ev.city}</td>
                      <td className="tabular">{ev.confirmedBookings}</td>
                      <td className="tabular muted">
                        {ev.bookedSeats} / {ev.totalSeats}
                      </td>
                      <td className="tabular">
                        <span className="progress-track">
                          <span className="progress-fill" style={{ width: `${Math.min(100, ev.occupancyPct)}%` }} />
                        </span>
                        {ev.occupancyPct}%
                      </td>
                      <td className="tabular"><strong>{formatINR(ev.revenueCents)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <div className="card">
        <h2 style={{ margin: '0 0 1.15rem', fontSize: '1.02rem', letterSpacing: '-0.02em' }}>New event</h2>
        <form className="form-stack" onSubmit={handleCreateEvent}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.9rem' }}>
            <div className="form-field">
              <label htmlFor="ev-title">Title</label>
              <input id="ev-title" className="input" required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Indie Rock Night" />
            </div>
            <div className="form-field">
              <label htmlFor="ev-venue">Venue</label>
              <input id="ev-venue" className="input" required value={venue} onChange={(e) => setVenue(e.target.value)} placeholder="Palace Grounds" />
            </div>
            <div className="form-field">
              <label htmlFor="ev-city">City</label>
              <input id="ev-city" className="input" required value={city} onChange={(e) => setCity(e.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="ev-cat">Category</label>
              <select id="ev-cat" className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="Concert">Concert</option>
                <option value="Comedy">Comedy</option>
                <option value="Conference">Conference</option>
                <option value="Sports">Sports</option>
              </select>
            </div>
            <div className="form-field">
              <label htmlFor="ev-date">Date & time</label>
              <input id="ev-date" className="input" type="datetime-local" required value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
            </div>
            <div className="form-field">
              <label htmlFor="ev-vip">VIP price (₹) · 12 seats</label>
              <input id="ev-vip" className="input" type="number" min={1} required value={vipPrice} onChange={(e) => setVipPrice(Number(e.target.value))} />
            </div>
            <div className="form-field">
              <label htmlFor="ev-std">Standard price (₹) · 24 seats</label>
              <input id="ev-std" className="input" type="number" min={1} required value={stdPrice} onChange={(e) => setStdPrice(Number(e.target.value))} />
            </div>
          </div>
          <div className="form-field">
            <label htmlFor="ev-desc">Description</label>
            <textarea id="ev-desc" className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Short event summary" />
          </div>
          <div>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? 'Publishing…' : 'Publish event'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
