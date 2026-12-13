import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, NavLink, Link } from 'react-router-dom';
import './styles.css';
import { SessionProvider, homeFor, useSession } from './session.js';
import { Button } from './ui.js';
import { LandingPage, PublicQuotePage, TrackPage, VerifyPage } from './pages/public.js';
import { ForgotPasswordPage, RegisterPage, ResetPasswordPage, SignInPage } from './pages/auth.js';
import { CustomerHome, NewRequestPage, CustomerRequestPage, CustomerOrderPage } from './pages/customer.js';
import { ManagerHome, ManagerRequestPage, ManagerOrderPage, ManagerEarningsPage } from './pages/manager.js';
import { PrinterHome, PrinterJobPage, PrinterRatesPage, PrinterPayoutsPage } from './pages/printer.js';
import { OpsHome, OpsVerificationsPage, OpsPaymentsPage, OpsOrdersPage, OpsAuditPage } from './pages/ops.js';

const NAV: Record<string, Array<{ to: string; label: string }>> = {
  customer: [
    { to: '/app/customer', label: 'My jobs' },
    { to: '/new-request', label: 'New request' },
  ],
  manager: [
    { to: '/app/manager', label: 'Inbox' },
    { to: '/app/manager/earnings', label: 'Earnings' },
  ],
  printer: [
    { to: '/app/printer', label: 'Offers & jobs' },
    { to: '/app/printer/rates', label: 'Rate card' },
    { to: '/app/printer/payouts', label: 'Payouts' },
  ],
  ops: [
    { to: '/app/ops', label: 'Overview' },
    { to: '/app/ops/verifications', label: 'Verifications' },
    { to: '/app/ops/payments', label: 'Payments' },
    { to: '/app/ops/orders', label: 'Orders' },
    { to: '/app/ops/audit', label: 'Audit' },
  ],
};

function Shell(): JSX.Element {
  const { me, signOut } = useSession();
  const location = useLocation();
  const role = me?.user?.role;
  const paymentsMode = me?.payments_mode;

  return (
    <div className="app-shell">
      {paymentsMode === 'simulator' ? (
        <div className="demo-banner">
          <div className="container">
            <strong>Demo mode.</strong>
            <span>Payments run against a local simulator. No money moves and no phone is ever charged.</span>
          </div>
        </div>
      ) : null}
      <header className="topbar">
        <div className="container topbar-inner">
          <Link to={me?.user ? homeFor(role) : '/'} className="brand">
            <span className="brand-mark" aria-hidden="true">P</span>
            Printy
          </Link>
          {role ? (
            <nav className="nav" aria-label="Main">
              {(NAV[role] ?? []).map((item) => (
                <NavLink key={item.to} to={item.to} className={({ isActive }) => (isActive || location.pathname.startsWith(`${item.to}/`) ? 'active' : '')}>
                  {item.label}
                </NavLink>
              ))}
            </nav>
          ) : (
            <nav className="nav" aria-label="Main">
              <NavLink to="/#how">How it works</NavLink>
              <NavLink to="/track">Track an order</NavLink>
            </nav>
          )}
          <div className="topbar-spacer" />
          {me?.user ? (
            <div className="row">
              <div className="who">
                <strong>{me.user.full_name}</strong>
                {role === 'ops' ? 'Printy operations' : role}
              </div>
              <Button variant="secondary" onClick={() => void signOut()}>
                Sign out
              </Button>
            </div>
          ) : (
            <div className="row">
              <Link className="btn btn-ghost" to="/sign-in">
                Sign in
              </Link>
              <Link className="btn btn-primary" to="/register">
                Create account
              </Link>
            </div>
          )}
        </div>
      </header>
      <main className="page">
        <Outlet />
      </main>
      <footer className="footer">
        <div className="container row-between">
          <span>Printy — manager-owned customer relationships, printer-owned production.</span>
          <span>
            <Link to="/track">Track</Link> · <Link to="/sign-in">Sign in</Link>
          </span>
        </div>
      </footer>
    </div>
  );
}

function RequireRole({ roles }: { roles: string[] }): JSX.Element {
  const { me, loading } = useSession();
  const location = useLocation();
  if (loading) return <p className="container muted">Checking your session…</p>;
  if (!me?.user) return <Navigate to={`/sign-in?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (!roles.includes(me.user.role)) return <Navigate to={homeFor(me.user.role)} replace />;
  return <Outlet />;
}

function NotFound(): JSX.Element {
  return (
    <div className="container-narrow stack">
      <h1>Page not found</h1>
      <p className="muted">That page does not exist. The link may be old.</p>
      <Link className="btn btn-primary" to="/">
        Back to Printy
      </Link>
    </div>
  );
}

function App(): JSX.Element {
  return (
    <Routes>
      <Route element={<Shell />}>
        <Route index element={<LandingPage />} />
        <Route path="sign-in" element={<SignInPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route path="verify" element={<VerifyPage />} />
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route path="q/:token" element={<PublicQuotePage />} />
        <Route path="track" element={<TrackPage />} />
        <Route path="track/:reference" element={<TrackPage />} />

        <Route element={<RequireRole roles={['customer']} />}>
          <Route path="app/customer" element={<CustomerHome />} />
          <Route path="app/customer/requests/:id" element={<CustomerRequestPage />} />
          <Route path="app/customer/orders/:id" element={<CustomerOrderPage />} />
          <Route path="new-request" element={<NewRequestPage />} />
        </Route>

        <Route element={<RequireRole roles={['manager']} />}>
          <Route path="app/manager" element={<ManagerHome />} />
          <Route path="app/manager/requests/:id" element={<ManagerRequestPage />} />
          <Route path="app/manager/orders/:id" element={<ManagerOrderPage />} />
          <Route path="app/manager/earnings" element={<ManagerEarningsPage />} />
        </Route>

        <Route element={<RequireRole roles={['printer']} />}>
          <Route path="app/printer" element={<PrinterHome />} />
          <Route path="app/printer/jobs/:id" element={<PrinterJobPage />} />
          <Route path="app/printer/rates" element={<PrinterRatesPage />} />
          <Route path="app/printer/payouts" element={<PrinterPayoutsPage />} />
        </Route>

        <Route element={<RequireRole roles={['ops']} />}>
          <Route path="app/ops" element={<OpsHome />} />
          <Route path="app/ops/verifications" element={<OpsVerificationsPage />} />
          <Route path="app/ops/payments" element={<OpsPaymentsPage />} />
          <Route path="app/ops/orders" element={<OpsOrdersPage />} />
          <Route path="app/ops/audit" element={<OpsAuditPage />} />
        </Route>

        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
