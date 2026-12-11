import {
  mkdir,
  readFile,
  rename,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { createHostLimiter, hostKeyOf } from '@lde/host-limiter';
import { fetchPublic } from '@lde/public-fetch';
import {
  type Change,
  discoverChanges,
} from '@lde/iiif-change-discovery-client';

export interface HarvestOptions {
  /** The URL of the stream: its `OrderedCollection`. */
  stream: string;
  /**
   * The directory to keep the records in, one N-Triples file per record. The
   * harvester owns it: nothing else may write to it or change the files’
   * modification times, which record when each record last changed.
   */
  directory: string;
  /**
   * IRI prefixes to replace in every record, such as a publisher’s new IRIs
   * for the ones its records still link to.
   */
  rewrite?: ReadonlyMap<string, string>;
  fetch?: typeof globalThis.fetch;
}

export interface HarvestResult {
  /** Records written or deleted. */
  readonly applied: number;
  /** Records that could not be fetched; the next harvest tries them again. */
  readonly failed: readonly { id: string; error: unknown }[];
}

/**
 * Bring the directory up to date with the stream: write each record that
 * changed since the last harvest as N-Triples, and empty the file of each
 * record that was deleted. The first harvest reads the whole stream.
 *
 * A record’s file is replaced in one step, so a reader never sees half of one.
 * An empty file stands for a deleted record. The harvest moves its checkpoint
 * only when every record could be fetched; otherwise the next harvest reads the
 * same part of the stream again.
 *
 * Throws when the stream cannot be read or the publisher refuses the
 * harvester (HTTP 403 or 429): carrying on would only make that worse.
 */
export async function harvest({
  stream,
  directory,
  rewrite = new Map(),
  fetch = globalThis.fetch,
}: HarvestOptions): Promise<HarvestResult> {
  await mkdir(directory, { recursive: true });
  const identified = withUserAgent(fetch);
  const checkpointFile = join(directory, CHECKPOINT);
  const changes = discoverChanges(stream, {
    since: await readCheckpoint(checkpointFile),
    lastProcessed: (ids) => lastProcessed(directory, ids),
    fetch: identified,
  });

  let applied = 0;
  const failed: { id: string; error: unknown }[] = [];
  // One limiter for the whole run, so what it learns about the publisher
  // carries over from page to page.
  const limiter = createHostLimiter(MAX_REQUESTS, MAX_REQUESTS);
  // Once the publisher refuses us, cancel the requests in flight and start no
  // more, rather than finish the batch against a publisher that said stop.
  const refused = new AbortController();
  for await (const batch of changes) {
    await Promise.all(
      batch.map((change) =>
        limiter.run(hostOf(change.id), async (slot) => {
          if (refused.signal.aborted) {
            slot.ignore();
            return;
          }
          try {
            await apply(change, directory, rewrite, identified, refused.signal);
            applied++;
          } catch (error) {
            if (error instanceof RefusedError) {
              refused.abort(error);
            }
            slot.overloaded();
            failed.push({ id: change.id, error });
          }
        }),
      ),
    );
    if (refused.signal.aborted) {
      throw refused.signal.reason;
    }
  }

  if (failed.length === 0 && changes.checkpoint !== undefined) {
    await replaceFile(checkpointFile, changes.checkpoint.toISOString());
  }
  return { applied, failed };
}

/**
 * How many records to fetch at once. This caps concurrency, not rate: against
 * Getty, which allows 600 requests a minute, two came to about 330 a minute.
 */
const MAX_REQUESTS = 2;

/** How long fetching one record may take. */
const RECORD_TIMEOUT_MS = 60_000;

const CHECKPOINT = 'checkpoint';

/**
 * The publisher refused the harvester, by blocking or rate limiting it.
 */
class RefusedError extends Error {}

/**
 * Write a record that was created or updated, or empty the file of one that
 * was deleted, and stamp the file with the change’s time.
 */
async function apply(
  change: Change,
  directory: string,
  rewrite: ReadonlyMap<string, string>,
  fetch: typeof globalThis.fetch,
  refused: AbortSignal,
): Promise<void> {
  let content = '';
  if (change.kind === 'update') {
    // The record’s URI comes from the publisher’s data, so, like the stream’s
    // pages, it may reach public addresses only, and its size is bounded.
    const response = await fetchPublic(change.id, {
      fetch,
      headers: { Accept: N_TRIPLES },
      signal: AbortSignal.any([
        refused,
        AbortSignal.timeout(RECORD_TIMEOUT_MS),
      ]),
    });
    // A record in another format would be stamped as current and never
    // fetched again, and would break the store’s load of the whole directory.
    const type = response.headers.get('Content-Type') ?? '';
    const mediaType = type.split(';')[0].trim().toLowerCase();
    if (response.ok && mediaType === N_TRIPLES) {
      content = rewritten(await response.text(), rewrite);
    } else {
      await response.body?.cancel();
      if (response.status === 403 || response.status === 429) {
        throw new RefusedError(
          `${change.id} answered HTTP ${response.status}: the publisher refuses the harvester`,
        );
      }
      if (response.ok) {
        throw new Error(`${change.id} answered ${type || 'no Content-Type'}`);
      }
      // A record that is gone was deleted after the stream said it changed.
      if (response.status !== 404 && response.status !== 410) {
        throw new Error(`${change.id} answered HTTP ${response.status}`);
      }
    }
  }
  await replaceFile(fileOf(directory, change.id), content, change.time);
}

const N_TRIPLES = 'application/n-triples';

/**
 * The host a record is fetched from, to limit requests by. An ID that is not
 * a URL gets a key of its own, and fails when it is fetched.
 */
function hostOf(id: string): string {
  return URL.canParse(id) ? hostKeyOf(new URL(id)) : id;
}

const USER_AGENT =
  'NDE-ChangeDiscoveryHarvester/1.0 (+https://github.com/netwerk-digitaal-erfgoed/services)';

/**
 * Identify the harvester on every request it makes, for stream pages and
 * records alike.
 */
function withUserAgent(
  fetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set('User-Agent', USER_AGENT);
    return fetch(input, { ...init, headers });
  };
}

/**
 * Tell which changes the directory already has: a file’s modification time is
 * the time of the change last written to it.
 */
async function lastProcessed(
  directory: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, Date>> {
  const entries = await Promise.all(
    ids.map(async (id): Promise<[string, Date][]> => {
      try {
        // A modification time goes through float seconds, which can turn a
        // change at .123 s into .1229…: round it back, or the change looks
        // newer than the file and is fetched again on every run.
        const { mtimeMs } = await stat(fileOf(directory, id));
        return [[id, new Date(Math.round(mtimeMs))]];
      } catch {
        return [];
      }
    }),
  );
  return new Map(entries.flat());
}

/**
 * The time of the newest change the last complete harvest saw. A missing or
 * unreadable checkpoint, such as one a crash left empty, means reading the
 * whole stream again.
 */
async function readCheckpoint(file: string): Promise<Date | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return undefined;
  }
  const time = new Date(text.trim());
  return Number.isNaN(time.getTime()) ? undefined : time;
}

/**
 * Replace a file in one step, by writing a temporary file next to it and
 * moving that into place.
 */
async function replaceFile(
  file: string,
  content: string,
  time?: Date,
): Promise<void> {
  const temporary = `${file}.tmp`;
  await writeFile(temporary, content);
  if (time !== undefined) {
    await utimes(temporary, time, time);
  }
  await rename(temporary, file);
}

/**
 * The file a record is kept in: its URI, encoded to be a file name.
 */
function fileOf(directory: string, id: string): string {
  return join(directory, `${encodeURIComponent(id)}.nt`);
}

function rewritten(
  nTriples: string,
  rewrite: ReadonlyMap<string, string>,
): string {
  let result = nTriples;
  for (const [from, to] of rewrite) {
    result = result.replaceAll(`<${from}`, `<${to}`);
  }
  return result;
}
