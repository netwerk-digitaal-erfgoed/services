#!/usr/bin/env tsx
// @nx-target-name: serve
import { LogController } from 'fastify';
import { server } from './server';
import { StatusPage } from './status-page';

async function start() {
  const statusPageId = process.env.UPTIMEROBOT_STATUS_PAGE_ID;
  const apiKey = process.env.UPTIMEROBOT_API_KEY;
  if (!statusPageId || !apiKey) {
    throw new Error(
      'Set UPTIMEROBOT_STATUS_PAGE_ID and UPTIMEROBOT_API_KEY (a read-only UptimeRobot API key).',
    );
  }

  const app = await server((log) => new StatusPage(statusPageId, apiKey, log), {
    logger: true,
    // Every page view and readiness probe is a request; log only errors.
    logController: new LogController({ disableRequestLogging: true }),
  });
  await app.listen({
    host: process.env.HOST ?? 'localhost',
    port: process.env.PORT ? Number(process.env.PORT) : 3000,
  });

  process.on('SIGTERM', async () => {
    await app.close();
    process.exit(0);
  });
}

start().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
