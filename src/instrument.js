// Loaded with `node --import` so Sentry can instrument modules before they load.
// No SENTRY_DSN -> Sentry stays off and every Sentry call is a no-op.
import * as Sentry from '@sentry/node';

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? 'local',
    tracesSampleRate: 1.0,
    enableLogs: true,
  });
}
