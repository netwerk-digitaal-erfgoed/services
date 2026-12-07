import fastify, {
  type FastifyBaseLogger,
  type FastifyServerOptions,
} from 'fastify';
import cors from '@fastify/cors';
import type { StatusPage } from './status-page';

export async function server(
  createStatusPage: (log: FastifyBaseLogger) => StatusPage,
  options: FastifyServerOptions = {},
) {
  const app = fastify(options);
  const statusPage = createStatusPage(app.log);
  // Websites fetch announcements from the browser.
  await app.register(cors);

  app.get<{ Querystring: { service: string } }>(
    '/announcements',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['service'],
          properties: {
            // The title prefix code, such as TN for “[TN] …”.
            service: { type: 'string', pattern: '^[A-Z]+$' },
          },
        },
      },
    },
    async (request, reply) => {
      void reply.header('Cache-Control', `public, max-age=${MAX_AGE_SECONDS}`);
      return statusPage.announcements(request.query.service);
    },
  );

  return app;
}

// Matches the status page cache, so a banner shows up or goes away within about
// two minutes.
const MAX_AGE_SECONDS = 60;
