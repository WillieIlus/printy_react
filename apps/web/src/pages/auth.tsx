import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError, api } from '../api.js';
import { homeFor, useSession } from '../session.js';
import { Button, Card, ErrorNote, Field, Note } from '../ui.js';

export function SignInPage(): JSX.Element {
  const { signIn } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const next = params.get('next');

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const me = await signIn(email, password);
      navigate(next && next.startsWith('/') ? next : homeFor(me.user?.role), { replace: true });
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-card">
      <Card title="Sign in">
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field label="Email" error={error instanceof ApiError ? error.fields.email : undefined}>
            <input type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          </Field>
          <Field label="Password" error={error instanceof ApiError ? error.fields.password : undefined}>
            <input
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <ErrorNote error={error} />
          <Button type="submit" loading={busy}>
            Sign in
          </Button>
          <div className="row-between">
            <Link to="/forgot-password" className="small">
              Forgot your password?
            </Link>
            <Link to="/register" className="small">
              Create an account
            </Link>
          </div>
        </form>
      </Card>
      <p className="muted small center" style={{ marginTop: '0.9rem' }}>
        Demo accounts: customer@printy.test · manager@printy.test · printer@printy.test · ops@printy.test — password
        PrintyDemo2024!
      </p>
    </div>
  );
}

export function RegisterPage(): JSX.Element {
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    password: '',
    role: 'customer' as 'customer' | 'manager' | 'printer',
    businessName: '',
  });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [verifyToken, setVerifyToken] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ id: string; dev_verification_token?: string }>('/auth/register', {
        body: {
          fullName: form.fullName,
          email: form.email,
          password: form.password,
          role: form.role,
          ...(form.role === 'customer' ? {} : { businessName: form.businessName }),
        },
      });
      setVerifyToken(result.dev_verification_token ?? '');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  if (verifyToken !== null) {
    return (
      <div className="auth-card stack">
        <Card title="One more step">
          <p className="muted">
            We would normally email you a confirmation link. This deployment has no mail transport, so the link is shown
            here instead — it is never returned in production.
          </p>
          {verifyToken ? (
            <Link className="btn btn-primary" to={`/verify?token=${encodeURIComponent(verifyToken)}`}>
              Confirm my email
            </Link>
          ) : (
            <Note tone="info">Ask Printy operations to confirm your account.</Note>
          )}
        </Card>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <Card title="Create your account">
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Field label="I am a">
            <select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as typeof form.role })}>
              <option value="customer">Customer — I need printing</option>
              <option value="manager">Manager — I broker print work</option>
              <option value="printer">Printer — I run a shop</option>
            </select>
          </Field>
          <Field label="Full name" error={error instanceof ApiError ? error.fields.fullName : undefined}>
            <input required value={form.fullName} onChange={(event) => setForm({ ...form, fullName: event.target.value })} />
          </Field>
          {form.role !== 'customer' ? (
            <Field
              label={form.role === 'manager' ? 'Studio or business name' : 'Shop name'}
              error={error instanceof ApiError ? error.fields.businessName : undefined}
            >
              <input
                required
                value={form.businessName}
                onChange={(event) => setForm({ ...form, businessName: event.target.value })}
              />
            </Field>
          ) : null}
          <Field label="Email" error={error instanceof ApiError ? error.fields.email : undefined}>
            <input type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
          </Field>
          <Field
            label="Password"
            hint="At least 10 characters. Length beats punctuation."
            error={error instanceof ApiError ? error.fields.password : undefined}
          >
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={10}
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </Field>
          <ErrorNote error={error} />
          <Button type="submit" loading={busy}>
            Create account
          </Button>
          <p className="muted small">
            Already registered? <Link to="/sign-in">Sign in</Link>
          </p>
          {form.role !== 'customer' ? (
            <Note tone="info">Managers and printers are reviewed by Printy operations before they can quote or take work.</Note>
          ) : null}
        </form>
      </Card>
    </div>
  );
}

export function ForgotPasswordPage(): JSX.Element {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ dev_reset_token?: string }>('/auth/forgot-password', { body: { email } });
      setToken(result.dev_reset_token ?? '');
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-card stack">
      <Card title="Reset your password">
        {token === null ? (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field label="Email">
              <input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
            </Field>
            <ErrorNote error={error} />
            <Button type="submit" loading={busy}>
              Send reset link
            </Button>
            <p className="muted small">We give the same answer whether or not that email has an account.</p>
          </form>
        ) : (
          <>
            <Note tone="info">If that email has an account, a reset link has been queued.</Note>
            {token ? (
              <Link className="btn btn-primary" to={`/reset-password?token=${encodeURIComponent(token)}`} style={{ marginTop: '0.8rem' }}>
                Continue (demo link)
              </Link>
            ) : null}
          </>
        )}
      </Card>
    </div>
  );
}

export function ResetPasswordPage(): JSX.Element {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/auth/reset-password', { body: { token, password } });
      setDone(true);
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-card">
      <Card title="Choose a new password">
        {done ? (
          <>
            <Note tone="ok">Password changed. Every other session has been signed out.</Note>
            <Link className="btn btn-primary" to="/sign-in" style={{ marginTop: '0.8rem' }}>
              Sign in
            </Link>
          </>
        ) : (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <Field label="New password" hint="At least 10 characters.">
              <input
                type="password"
                autoComplete="new-password"
                minLength={10}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </Field>
            <ErrorNote error={error} />
            <Button type="submit" loading={busy} disabled={!token}>
              Change password
            </Button>
          </form>
        )}
      </Card>
    </div>
  );
}
