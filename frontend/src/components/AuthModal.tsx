import { FormEvent, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { User } from '../types';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onSuccess: (token: string, user: User) => void;
}

export function AuthModal({ open, onClose, onSuccess }: AuthModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res =
        mode === 'login'
          ? await api.login({ email, password })
          : await api.signup({ name, email, password });
      onSuccess(res.data.token, res.data.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <dialog ref={dialogRef} onCancel={onClose} aria-labelledby="auth-dialog-title">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem' }}>
        <h2 id="auth-dialog-title" style={{ margin: 0, fontSize: '1.2rem', letterSpacing: '-0.025em' }}>
          {mode === 'login' ? 'Sign in' : 'Create account'}
        </h2>
        <button type="button" className="btn btn-ghost" onClick={onClose} aria-label="Close dialog">
          ✕
        </button>
      </div>

      {error && <div className="banner banner-error" role="alert">{error}</div>}

      <form className="form-stack" onSubmit={handleSubmit}>
        {mode === 'signup' && (
          <div className="form-field">
            <label htmlFor="auth-name">Full name</label>
            <input
              id="auth-name"
              name="name"
              className="input"
              required
              minLength={2}
              autoComplete="name"
              enterKeyHint="next"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Aarav Sharma"
            />
          </div>
        )}
        <div className="form-field">
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            name="email"
            className="input"
            type="email"
            required
            spellCheck={false}
            autoComplete="username"
            enterKeyHint="next"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
          />
        </div>
        <div className="form-field">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <label htmlFor="auth-password">Password</label>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: '0.1rem 0.4rem', fontSize: '0.76rem' }}
              onClick={() => setShowPassword((prev) => !prev)}
            >
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          {mode === 'signup' && (
            <span className="subtle" id="auth-pw-hint">At least 8 characters</span>
          )}
          <input
            id="auth-password"
            name="password"
            className="input"
            type={showPassword ? 'text' : 'password'}
            required
            minLength={mode === 'signup' ? 8 : 1}
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            enterKeyHint="done"
            aria-describedby={mode === 'signup' ? 'auth-pw-hint' : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />
        </div>
        <button type="submit" className="btn btn-primary btn-lg" disabled={busy} style={{ marginTop: '0.25rem' }}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
      </form>

      <div style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--border)', fontSize: '0.82rem' }}>
        <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, fontSize: '0.78rem', padding: '0.4rem 0.5rem' }}
            onClick={() => {
              setMode('login');
              setEmail('user@ticketrush.dev');
              setPassword('User1234!');
            }}
          >
            Fill User Demo
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1, fontSize: '0.78rem', padding: '0.4rem 0.5rem' }}
            onClick={() => {
              setMode('login');
              setEmail('admin@ticketrush.dev');
              setPassword('Admin123!');
            }}
          >
            Fill Admin Demo
          </button>
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          style={{ width: '100%', fontSize: '0.82rem' }}
          onClick={() => {
            setMode(mode === 'login' ? 'signup' : 'login');
            setError(null);
          }}
        >
          {mode === 'login' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
        </button>
      </div>
    </dialog>
  );
}
