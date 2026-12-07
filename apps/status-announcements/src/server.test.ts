import { describe, expect, it, vi } from 'vitest';
import { server } from './server';
import type { Announcement, StatusPage } from './status-page';

const announcement: Announcement = {
  id: 1,
  title: 'Search unavailable',
  content: 'A source is down.',
  kind: 'issue',
};

function statusPageWith(announcements: Announcement[]) {
  return {
    announcements: vi.fn().mockResolvedValue(announcements),
  } as unknown as StatusPage;
}

describe('GET /announcements', () => {
  it('returns the announcements for a service, cacheable by browsers', async () => {
    const statusPage = statusPageWith([announcement]);
    const app = await server(() => statusPage);

    const response = await app.inject({
      url: '/announcements?service=TN',
      headers: { Origin: 'https://termennetwerk.netwerkdigitaalerfgoed.nl' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([announcement]);
    expect(response.headers['cache-control']).toBe('public, max-age=60');
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(statusPage.announcements).toHaveBeenCalledWith('TN');
  });

  it.each([
    '/announcements',
    '/announcements?service=tn',
    '/announcements?service=T]',
  ])('rejects %s', async (url) => {
    const app = await server(() => statusPageWith([]));

    const response = await app.inject({ url });

    expect(response.statusCode).toBe(400);
  });
});
