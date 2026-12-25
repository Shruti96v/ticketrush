import { useEffect, useState } from 'react';
import { api, formatINR } from './api';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal } from './components/AuthModal';
import { MyBookings } from './components/MyBookings';
import { SeatMap } from './components/SeatMap';
import type { EventSummary, User } from './types';

type View = 'events' | 'event-detail' | 'bookings' | 'admin';

const TOKEN_KEY = 'ticketrush_token';
const CATEGORIES = ['', 'Concert', 'Comedy', 'Conference', 'Sports'];

function getDateParts(iso: string) {
  const d = new Date(iso);
  return {
    month: d.toLocaleString('en-IN', { month: 'short' }).toUpperCase(),
    day: String(d.getDate()).padStart(2, '0'),
    time: d.toLocaleString('en-IN', { weekday: 'short', hour: '2-digit', minute: '2-digit' }),
  };
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(TOKEN_KEY));
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<View>('events');
  const [authOpen, setAuthOpen] = useState(false);

  const [events, setEvents] = useState<EventSummary[]>([]);
  const [eventsCache, setEventsCache] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<EventSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    api
      .me(token)
      .then((res) => setUser(res.data.user))
      .catch(() => {
        localStorage.removeItem(TOKEN_KEY);
        setToken(null);
        setUser(null);
      });
  }, [token]);

  const loadEvents = async (searchOverride?: string) => {
    setError(null);
    setLoading(true);
    try {
      const q = (searchOverride ?? search).trim();
      const res = await api.listEvents(
        { search: q || undefined, category: category || undefined },
        token
      );
      setEvents(res.data.events);
      setEventsCache(res.cacheHeader);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach TicketRush API');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadEvents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [category, token]);

  const handleAuthSuccess = (newToken: string, newUser: User) => {
    localStorage.setItem(TOKEN_KEY, newToken);
    setToken(newToken);
    setUser(newUser);
  };

  const handleLogout = () => {
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setUser(null);
    setView('events');
  };

  return (
    <>
      <header className="header-bar">
        <div className="navbar">
          <button type="button" className="brand" onClick={() => setView('events')}>
            <span className="brand-mark" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path
                  d="M2 5.2A1.2 1.2 0 0 1 3.2 4h9.6A1.2 1.2 0 0 1 14 5.2v1.3a1.5 1.5 0 0 0 0 3v1.3A1.2 1.2 0 0 1 12.8 12H3.2A1.2 1.2 0 0 1 2 10.8V9.5a1.5 1.5 0 0 0 0-3V5.2Z"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
            TicketRush
          </button>

          <nav className="nav-center" aria-label="Primary navigation">
            <button
              type="button"
              className={`nav-link ${view === 'events' || view === 'event-detail' ? 'active' : ''}`}
              onClick={() => setView('events')}
            >
              Events
            </button>
            {user && (
              <button
                type="button"
                className={`nav-link ${view === 'bookings' ? 'active' : ''}`}
                onClick={() => setView('bookings')}
              >
                Bookings
              </button>
            )}
            {user?.role === 'admin' && (
              <button
                type="button"
                className={`nav-link ${view === 'admin' ? 'active' : ''}`}
                onClick={() => setView('admin')}
              >
                Admin
              </button>
            )}
          </nav>

          <div className="nav-right">
            {user ? (
              <>
                <span className="user-chip" title={user.email}>
                  <span className="avatar" aria-hidden="true">{initials(user.name)}</span>
                  <span>{user.name.split(' ')[0]}</span>
                </span>
                <button type="button" className="btn btn-ghost" onClick={handleLogout}>
                  Sign out
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setAuthOpen(true)}>
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="app-shell">
        <main className="page-main">
          {view === 'events' && (
            <section>
              <div className="hero">
                <h1>Live events, reserved in real time.</h1>
                <p>Pick your seats from live availability. Holds stay locked for 5 minutes while you check out.</p>
              </div>

              <div className="filter-bar">
                <div className="segmented" role="group" aria-label="Filter by category">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat || 'all'}
                      type="button"
                      className={`seg-btn ${category === cat ? 'active' : ''}`}
                      onClick={() => setCategory(cat)}
                    >
                      {cat || 'All'}
                    </button>
                  ))}
                </div>

                <form
                  className="search-wrap"
                  onSubmit={(e) => {
                    e.preventDefault();
                    loadEvents();
                  }}
                >
                  <svg
                    className="search-icon"
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <circle cx="11" cy="11" r="8" />
                    <path d="m21 21-4.3-4.3" />
                  </svg>
                  <input
                    className="input search-input"
                    type="search"
                    placeholder="Search events or cities"
                    aria-label="Search events or cities"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      if (e.target.value === '') loadEvents('');
                    }}
                  />
                </form>
              </div>

              {error && <div className="banner banner-error" role="alert">{error}</div>}

              {loading && events.length === 0 ? (
                <div className="empty-state">Loading events…</div>
              ) : events.length === 0 ? (
                <div className="empty-state">No events match your filter.</div>
              ) : (
                <div className="events-grid">
                  {events.map((ev) => {
                    const dt = getDateParts(ev.starts_at);
                    const coverClass = `event-cover event-cover-${ev.category.toLowerCase()}`;
                    const soldOut = ev.available_seats === 0;
                    return (
                      <button
                        type="button"
                        className="event-card"
                        key={ev.id}
                        onClick={() => {
                          setSelectedEvent(ev);
                          setView('event-detail');
                        }}
                      >
                        <div className={coverClass}>
                          <div className="date-tile">
                            <span className="date-tile-month">{dt.month}</span>
                            <span className="date-tile-day tabular">{dt.day}</span>
                          </div>
                          <span className="category-tag">{ev.category}</span>
                        </div>
                        <div className="event-body">
                          <h2 className="event-title">{ev.title}</h2>
                          <p className="event-meta">
                            {ev.venue}, {ev.city} · {dt.time}
                          </p>
                          {ev.description && <p className="event-desc">{ev.description}</p>}
                          <div className="event-footer">
                            <div className="event-price tabular">
                              <span>From </span>
                              {formatINR(ev.min_price_cents)}
                            </div>
                            <span className="availability tabular">
                              <span className={`dot ${soldOut ? 'dot-soldout' : ''}`} aria-hidden="true" />
                              {soldOut ? 'Sold out' : `${ev.available_seats} left`}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {view === 'event-detail' && selectedEvent && (
            <SeatMap
              eventId={selectedEvent.id}
              eventTitle={selectedEvent.title}
              venueLine={`${selectedEvent.venue}, ${selectedEvent.city}`}
              token={token}
              onRequireAuth={() => setAuthOpen(true)}
              onBack={() => {
                setView('events');
                loadEvents();
              }}
              onBooked={() => setView('bookings')}
            />
          )}

          {view === 'bookings' && token && <MyBookings token={token} />}

          {view === 'admin' && token && user?.role === 'admin' && (
            <AdminDashboard token={token} onEventCreated={() => loadEvents()} />
          )}
        </main>

        <footer className="page-footer">
          <span>TicketRush</span>
          <span className="live-indicator">
            <span className="dot" aria-hidden="true" />
            Live availability{eventsCache ? ` · Cache ${eventsCache.toLowerCase()}` : ''}
          </span>
        </footer>
      </div>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={handleAuthSuccess}
      />
    </>
  );
}
