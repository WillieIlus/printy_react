import { buildApp, simulatorProvider } from './app.js';
import { loadConfig } from './env.js';
import { migrate, openDb } from './db/index.js';
import { RateLimiter } from './auth/rate-limit.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const db = openDb({ dbPath: config.dbPath });
  migrate(db);

  const provider = simulatorProvider(config);
  const app = await buildApp({
    db,
    config,
    provider,
    limiter: new RateLimiter(),
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, 'shutting_down');
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    { port: config.port, payments: config.paymentsMode, db: config.dbPath },
    'printy_api_listening',
  );
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Failed to start Printy API:', error);
  process.exit(1);
});
