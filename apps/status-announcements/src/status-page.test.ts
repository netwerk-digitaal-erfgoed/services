import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StatusPage } from './status-page';

describe('StatusPage', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const log = { warn: vi.fn() };
  let statusPage: StatusPage;

  beforeEach(() => {
    // lru-cache measures its TTL with the performance object it found when first
    // imported, so leave the real one in place and make it follow the fake clock.
    vi.useFakeTimers({
      now: new Date('2026-09-29T12:00:00.000Z'),
      toFake: [
        'Date',
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
      ],
    });
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now());
    vi.stubGlobal('fetch', fetchMock);
    statusPage = new StatusPage('891828', 'read-only-key', log);
  });

  afterEach(() => {
    fetchMock.mockReset();
    log.warn.mockReset();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('returns a service’s live announcements without their prefix', async () => {
    fetchMock.mockReturnValue(
      respondWith(
        uptimeRobotAnnouncement(),
        uptimeRobotAnnouncement({
          id: 2,
          title: '[TN]Scheduled maintenance',
          type: 'Maintenance',
        }),
        uptimeRobotAnnouncement({
          id: 9,
          title: '[TN] New source',
          type: 'Info',
        }),
        uptimeRobotAnnouncement({ id: 3, title: '[DR] Dataset Register down' }),
        uptimeRobotAnnouncement({ id: 10, title: '[TNX] Another service' }),
        uptimeRobotAnnouncement({
          id: 4,
          title: 'Problemen bij Termennetwerk',
        }),
        uptimeRobotAnnouncement({ id: 11, title: null }),
        uptimeRobotAnnouncement({
          id: 6,
          startDate: '2026-10-01T08:00:00.000Z',
        }),
        uptimeRobotAnnouncement({ id: 7, endDate: '2026-09-28T08:00:00.000Z' }),
        uptimeRobotAnnouncement({ id: 8, startDate: null }),
      ),
    );

    expect(await statusPage.announcements('TN')).toEqual([
      {
        id: 1,
        title: 'Search unavailable',
        content: 'A source is down.',
        kind: 'issue',
      },
      {
        id: 2,
        title: 'Scheduled maintenance',
        content: 'A source is down.',
        kind: 'maintenance',
      },
      {
        id: 9,
        title: 'New source',
        content: 'A source is down.',
        kind: 'info',
      },
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.uptimerobot.com/v3/psps/891828/announcements?status=PUBLISHED',
      expect.objectContaining({
        headers: { Authorization: 'Bearer read-only-key' },
      }),
    );
  });

  it('asks UptimeRobot once for all services', async () => {
    fetchMock.mockReturnValue(
      respondWith(
        uptimeRobotAnnouncement(),
        uptimeRobotAnnouncement({
          id: 2,
          title: '[DR] Registrations rejected',
        }),
      ),
    );

    expect(await statusPage.announcements('TN')).toHaveLength(1);
    expect(await statusPage.announcements('DR')).toEqual([
      expect.objectContaining({ id: 2, title: 'Registrations rejected' }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('turns HTML line breaks into newlines and leaves other markup as text', async () => {
    fetchMock.mockReturnValue(
      respondWith(
        uptimeRobotAnnouncement({ content: 'First <br />second<BR>third <b>' }),
      ),
    );

    const [announcement] = await statusPage.announcements('TN');
    expect(announcement.content).toBe('First\nsecond\nthird <b>');
  });

  it('decodes HTML entities without turning them into markup', async () => {
    fetchMock.mockReturnValue(
      respondWith(
        uptimeRobotAnnouncement({
          content: 'Art &amp; Architecture &lt;br&gt; &#8220;AAT&#8221;',
        }),
      ),
    );

    const [announcement] = await statusPage.announcements('TN');
    expect(announcement.content).toBe('Art & Architecture <br> “AAT”');
  });

  it('keeps at most one empty line between paragraphs', async () => {
    fetchMock.mockReturnValue(
      respondWith(
        uptimeRobotAnnouncement({ content: 'First\n\n\nsecond\n \n\nthird' }),
      ),
    );

    const [announcement] = await statusPage.announcements('TN');
    expect(announcement.content).toBe('First\n\nsecond\n\nthird');
  });

  it('hides an announcement once it ends, without asking UptimeRobot again', async () => {
    fetchMock.mockReturnValue(
      respondWith(
        uptimeRobotAnnouncement({ endDate: '2026-09-29T12:00:30.000Z' }),
      ),
    );

    expect(await statusPage.announcements('TN')).toHaveLength(1);
    vi.advanceTimersByTime(40 * 1000);
    expect(await statusPage.announcements('TN')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('serves expired announcements while refreshing them', async () => {
    fetchMock.mockReturnValueOnce(respondWith(uptimeRobotAnnouncement()));
    expect(await statusPage.announcements('TN')).toHaveLength(1);

    vi.advanceTimersByTime(2 * 60 * 1000);
    fetchMock.mockReturnValueOnce(respondWith());

    // The refresh is still pending, so the caller gets the previous result…
    expect(await statusPage.announcements('TN')).toHaveLength(1);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // …and the next caller the refreshed one.
    await vi.waitFor(async () =>
      expect(await statusPage.announcements('TN')).toEqual([]),
    );
  });

  it('keeps the last known announcements when UptimeRobot fails', async () => {
    fetchMock.mockReturnValueOnce(respondWith(uptimeRobotAnnouncement()));
    expect(await statusPage.announcements('TN')).toHaveLength(1);

    vi.advanceTimersByTime(2 * 60 * 1000);
    fetchMock.mockResolvedValue(new Response(null, { status: 429 }));
    await statusPage.announcements('TN');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    expect(await statusPage.announcements('TN')).toHaveLength(1);
    expect(log.warn).toHaveBeenCalled();
  });

  it('returns nothing when UptimeRobot cannot be reached at all', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    expect(await statusPage.announcements('TN')).toEqual([]);
  });
});

function uptimeRobotAnnouncement(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 1,
    title: '[TN] Search unavailable',
    content: 'A source is down.',
    type: 'Issue',
    startDate: '2026-09-20T08:00:00.000Z',
    endDate: null,
    ...overrides,
  };
}

function respondWith(...announcements: Record<string, unknown>[]) {
  return Promise.resolve(Response.json({ data: announcements }));
}
