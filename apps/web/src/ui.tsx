import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError, api, dateTime, formatKes } from './api.js';

export function Money({ cents, className }: { cents: number | null | undefined; className?: string }): JSX.Element {
  if (cents === null || cents === undefined) return <span className={className}>—</span>;
  return <span className={className}>{formatKes(cents)}</span>;
}

const STAGE_TONE: Record<string, string> = {
  awaiting_payment: 'tone-warn',
  awaiting_artwork: 'tone-warn',
  ready_to_start: 'tone-info',
  assigned: 'tone-info',
  in_production: 'tone-info',
  finishing: 'tone-info',
  quality_check: 'tone-info',
  ready_for_dispatch: 'tone-ok',
  dispatched: 'tone-ok',
  delivered: 'tone-ok',
  completed: 'tone-ok',
  cancelled: 'tone-muted',
  disputed: 'tone-danger',
};

export function StageBadge({ stage, label }: { stage: string; label?: string }): JSX.Element {
  return <span className={`badge ${STAGE_TONE[stage] ?? 'tone-muted'}`}>{label ?? stage.replace(/_/g, ' ')}</span>;
}

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: ReactNode;
  htmlFor?: string;
}): JSX.Element {
  return (
    <label className="field" htmlFor={htmlFor}>
      <span className="field-label">{label}</span>
      {children}
      {hint && !error ? <span className="field-hint">{hint}</span> : null}
      {error ? (
        <span className="field-error" role="alert">
          {error}
        </span>
      ) : null}
    </label>
  );
}

export function Button({
  children,
  onClick,
  type = 'button',
  variant = 'primary',
  disabled,
  loading,
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: 'button' | 'submit';
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  disabled?: boolean;
  loading?: boolean;
}): JSX.Element {
  return (
    <button className={`btn btn-${variant}`} type={type} onClick={onClick} disabled={disabled || loading}>
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Card({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }): JSX.Element {
  return (
    <section className={`card ${className ?? ''}`}>
      {title || actions ? (
        <header className="card-head">
          {title ? <h2>{title}</h2> : <span />}
          {actions}
        </header>
      ) : null}
      {children}
    </section>
  );
}

export function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' | 'danger' | 'ok' }): JSX.Element {
  return (
    <div className={`note note-${tone}`} role={tone === 'danger' ? 'alert' : undefined}>
      {children}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }): JSX.Element {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children ? <p className="muted">{children}</p> : null}
    </div>
  );
}

export function ErrorNote({ error }: { error: unknown }): JSX.Element | null {
  if (!error) return null;
  if (error instanceof ApiError) {
    const fields = Object.values(error.fields ?? {});
    return (
      <Note tone="danger">
        {error.message}
        {fields.length ? <span className="muted"> {fields.join(' ')}</span> : null}
      </Note>
    );
  }
  return <Note tone="danger">{error instanceof Error ? error.message : 'Something went wrong'}</Note>;
}

export function Timeline({ events }: { events: Array<{ id: string; type: string; to_state: string | null; created_at: string }> }): JSX.Element {
  if (events.length === 0) return <Empty title="No activity yet" />;
  return (
    <ol className="timeline">
      {events
        .slice()
        .reverse()
        .map((event) => (
          <li key={event.id}>
            <span className="timeline-dot" aria-hidden="true" />
            <div>
              <p className="timeline-title">{event.type.replace(/_/g, ' ')}</p>
              <p className="muted small">{dateTime(event.created_at)}</p>
            </div>
          </li>
        ))}
    </ol>
  );
}

interface AsyncState<T> {
  data: T | null;
  error: unknown;
  loading: boolean;
  reload: () => void;
  setData: (next: T) => void;
}

export function useApi<T>(path: string | null): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const [nonce, setNonce] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<T>(path)
      .then((result) => {
        if (!cancelled) {
          setData(result);
          setError(null);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(caught);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { data, error, loading, reload, setData };
}

export function DataState({ state, children }: { state: { loading: boolean; error: unknown }; children: ReactNode }): JSX.Element {
  if (state.loading) return <p className="muted">Loading…</p>;
  if (state.error) return <ErrorNote error={state.error} />;
  return <>{children}</>;
}

export function PageTitle({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }): JSX.Element {
  return (
    <header className="page-title">
      <div>
        <h1>{title}</h1>
        {subtitle ? <p className="muted">{subtitle}</p> : null}
      </div>
      {actions}
    </header>
  );
}
