import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = process.env.PRINTY_DATA_DIR ?? path.join(process.cwd(), '.data');

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value === '1' || value.toLowerCase() === 'true';
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export type PaymentsMode = 'simulator' | 'live' | 'disabled';

export interface Config {
  readonly env: 'development' | 'test' | 'production';
  readonly isProduction: boolean;
  readonly dataDir: string;
  readonly dbPath: string;
  readonly mediaDir: string;
  readonly port: number;
  readonly host: string;
  readonly webOrigin: string;
  readonly appUrl: string;
  readonly sessionTtlHours: number;
  readonly quoteExpiryHours: number;
  readonly offerExpiryHours: number;
  readonly paymentsMode: PaymentsMode;
  readonly simulatorSecret: string;
  readonly callbackSecret: string;
  readonly releaseGate: 'delivered' | 'completed';
  readonly trustedProxies: readonly string[];
  readonly workerMode: 'inline' | 'process' | 'off';
  readonly seedDemo: boolean;
  /** Serve the built web client from this process, so one origin holds the app and the API. */
  readonly serveWeb: boolean;
  readonly webDist: string;
  /** Sources allowed to frame the HTML document (`frame-ancestors`); empty means none. */
  readonly frameAncestors: readonly string[];
  /** Session cookie policy. `none` is required when the app runs inside a third-party frame. */
  readonly cookieSameSite: 'lax' | 'strict' | 'none';
  readonly cookieSecure: boolean;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const nodeEnv = (overrides.env ?? process.env.NODE_ENV ?? 'development') as Config['env'];
  // Fail-closed decisions must follow the configuration we were handed, not only the ambient
  // NODE_ENV: a caller that says "this is production" gets production behaviour.
  const isProduction = overrides.isProduction ?? nodeEnv === 'production';
  const dataDir = overrides.dataDir ?? root;
  if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });
  const mediaDir = overrides.mediaDir ?? path.join(dataDir, 'media');
  if (!existsSync(mediaDir)) mkdirSync(mediaDir, { recursive: true });

  const requestedMode = (process.env.PAYMENTS_MODE ?? (isProduction ? 'disabled' : 'simulator')) as PaymentsMode;
  // Fail closed: the simulator can never run in production, whatever the env says.
  const paymentsMode: PaymentsMode = isProduction && requestedMode === 'simulator' ? 'disabled' : requestedMode;

  const requestedSameSite = (overrides.cookieSameSite ?? process.env.COOKIE_SAMESITE ?? 'lax').toLowerCase();
  if (requestedSameSite !== 'lax' && requestedSameSite !== 'strict' && requestedSameSite !== 'none') {
    throw new Error(`COOKIE_SAMESITE must be lax, strict or none (got ${requestedSameSite})`);
  }
  const cookieSameSite = requestedSameSite;
  // Browsers reject `SameSite=None` without `Secure`, so asking for `none` implies it.
  const secureByDefault =
    overrides.cookieSecure ??
    (process.env.COOKIE_SECURE === undefined ? isProduction : bool(process.env.COOKIE_SECURE, false));
  const cookieSecure = secureByDefault || cookieSameSite === 'none';

  const simulatorSecret = process.env.PAYMENTS_SIMULATOR_SECRET ?? 'dev-simulator-secret-not-for-production';
  if (isProduction && paymentsMode === 'simulator') {
    throw new Error('Simulator payments cannot be enabled in production');
  }

  return {
    env: nodeEnv,
    isProduction,
    dataDir,
    dbPath: overrides.dbPath ?? process.env.PRINTY_DB_PATH ?? path.join(dataDir, 'printy.db'),
    mediaDir,
    port: overrides.port ?? int(process.env.PORT, 4000),
    host: overrides.host ?? process.env.HOST ?? '0.0.0.0',
    webOrigin: overrides.webOrigin ?? process.env.WEB_ORIGIN ?? 'http://localhost:5173',
    appUrl: overrides.appUrl ?? process.env.APP_URL ?? 'http://localhost:5173',
    sessionTtlHours: int(process.env.SESSION_TTL_HOURS, 24 * 7),
    quoteExpiryHours: int(process.env.QUOTE_EXPIRY_HOURS, 48),
    offerExpiryHours: int(process.env.OFFER_EXPIRY_HOURS, 12),
    paymentsMode: overrides.paymentsMode ?? paymentsMode,
    simulatorSecret: overrides.simulatorSecret ?? simulatorSecret,
    callbackSecret: process.env.PAYMENTS_CALLBACK_SECRET ?? 'dev-callback-secret',
    releaseGate: (process.env.RELEASE_GATE as Config['releaseGate']) ?? 'delivered',
    trustedProxies: (process.env.TRUSTED_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    workerMode: (process.env.WORKER as Config['workerMode']) ?? 'inline',
    seedDemo: bool(process.env.SEED_DEMO, false),
    serveWeb: overrides.serveWeb ?? bool(process.env.SERVE_WEB, false),
    // `apps/api/src/env.ts` → `apps/web/dist`, independent of the process working directory.
    webDist: overrides.webDist ?? process.env.PRINTY_WEB_DIST ?? path.resolve(import.meta.dirname, '..', '..', 'web', 'dist'),
    cookieSameSite,
    cookieSecure,
    frameAncestors:
      overrides.frameAncestors ??
      (process.env.FRAME_ANCESTORS ?? '')
        .split(/[\s,]+/)
        .map((source) => source.trim())
        .filter(Boolean),
    ...overrides,
  };
}
