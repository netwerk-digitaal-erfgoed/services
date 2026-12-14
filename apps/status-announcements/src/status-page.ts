// Announcements on the NDE status page (UptimeRobot). The status page is shared
// by all NDE services and an announcement carries no tags, so a title prefix
// scopes it to a service: “[TN] …” concerns the Termennetwerk.
//
// Design:
//   - Stale-while-revalidate: once the first response is in, a request never
//     waits for UptimeRobot; an expired entry is served while it refreshes.
//   - Fail open: a slow, failing or malformed response keeps the last known
//     announcements (none before the first success).
//   - The start and end dates are checked on every call, not when fetching, so an
//     announcement appears and disappears on time regardless of the cache.
import { decodeHTML } from 'entities';
import type { FastifyBaseLogger } from 'fastify';
import { LRUCache } from 'lru-cache';

export interface Announcement {
  id: number;
  title: string;
  content: string;
  kind: 'issue' | 'maintenance' | 'info';
}

export class StatusPage {
  private readonly cache: LRUCache<string, ScheduledAnnouncement[]>;

  constructor(
    private readonly id: string,
    private readonly apiKey: string,
    private readonly log: Pick<FastifyBaseLogger, 'warn'>,
  ) {
    this.cache = new LRUCache({
      max: 1,
      ttl: TTL_MILLISECONDS,
      allowStale: true,
      fetchMethod: async (_key, staleAnnouncements) => {
        try {
          return await this.fetchAnnouncements();
        } catch (error) {
          // Logged, so a revoked key or a changed API doesn’t go unnoticed.
          this.log.warn(
            { err: error },
            'Fetching status page announcements failed',
          );
          return staleAnnouncements ?? [];
        }
      },
    });
  }

  /**
   * Announcements currently published for a service, identified by its title
   * prefix code, such as `TN`. Never rejects: returns an empty list when the
   * status page cannot be reached.
   */
  async announcements(service: string): Promise<Announcement[]> {
    const prefix = `[${service}]`;
    const announcements = (await this.cache.fetch(this.id)) ?? [];
    const now = new Date();

    return announcements
      .filter(
        ({ title, startDate, endDate }) =>
          title.startsWith(prefix) &&
          startDate <= now &&
          (endDate === null || endDate > now),
      )
      .map(({ id, title, content, kind }) => ({
        id,
        title: title.slice(prefix.length).trim(),
        content,
        kind,
      }));
  }

  private async fetchAnnouncements(): Promise<ScheduledAnnouncement[]> {
    // Newest first; the first page holds far more published announcements than
    // a status page ever has at once.
    const response = await fetch(
      `https://api.uptimerobot.com/v3/psps/${encodeURIComponent(this.id)}/announcements?status=PUBLISHED`,
      {
        headers: { Authorization: `Bearer ${this.apiKey}` },
        signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
      },
    );
    if (!response.ok) {
      throw new Error(`UptimeRobot responded with ${response.status}`);
    }
    const { data } = (await response.json()) as {
      data: UptimeRobotAnnouncement[];
    };

    return data.flatMap(({ id, title, content, type, startDate, endDate }) => {
      if (title === null || startDate === null) {
        return [];
      }
      return [
        {
          id,
          title,
          content: toPlainText(content ?? ''),
          kind: KINDS[type ?? ''] ?? 'info',
          startDate: new Date(startDate),
          endDate: endDate === null ? null : new Date(endDate),
        },
      ];
    });
  }
}

/**
 * UptimeRobot escapes the text (“&amp;”); websites show it as plain text, so
 * decode it. A line break typed as HTML still breaks the line, and blank lines
 * from the editor collapse to one, as a paragraph break.
 */
function toPlainText(content: string): string {
  return decodeHTML(content.replace(/\s*<br\s*\/?>\s*/gi, '\n')).replace(
    /\n\s*\n\s*/g,
    '\n\n',
  );
}

// UptimeRobot’s rate limit is 10 requests per minute on the free plan, shared by
// every pod and every other API client on the account.
const TTL_MILLISECONDS = 60 * 1000;
const TIMEOUT_MILLISECONDS = 2000;

const KINDS: Record<string, Announcement['kind']> = {
  Issue: 'issue',
  Maintenance: 'maintenance',
};

interface ScheduledAnnouncement extends Announcement {
  startDate: Date;
  endDate: Date | null;
}

interface UptimeRobotAnnouncement {
  id: number;
  title: string | null;
  content: string | null;
  type: string | null;
  startDate: string | null;
  endDate: string | null;
}
