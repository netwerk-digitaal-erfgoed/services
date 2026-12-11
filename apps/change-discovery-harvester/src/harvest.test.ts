import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { harvest } from './harvest';

const STREAM = 'https://example.org/activity';
const PAGE = `${STREAM}/page-1`;
const RECORD = 'https://example.org/new/1';

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'harvest-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true });
});

/**
 * Build a fake `fetch` serving a one-page stream with the given activities,
 * and the given records as N-Triples.
 */
function publisher(
  activities: Record<string, unknown>[],
  records: Record<string, Response | string> = {},
) {
  const requested: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    requested.push(url);
    if (url === STREAM) {
      return Response.json({ id: STREAM, last: { id: PAGE } });
    }
    if (url === PAGE) {
      return Response.json({ id: PAGE, orderedItems: activities });
    }
    const record = records[url];
    if (record instanceof Response) {
      return record;
    }
    return record === undefined
      ? new Response('Not found', { status: 404 })
      : new Response(record, {
          headers: { 'Content-Type': 'application/n-triples' },
        });
  }) as typeof globalThis.fetch;
  return { fetch, requested };
}

function activity(type: string, id: string, endTime: string) {
  return { type, object: { id, type: 'Type' }, endTime };
}

const fileOf = (id: string) => join(directory, `${encodeURIComponent(id)}.nt`);

describe('harvest', () => {
  it('writes each changed record as N-Triples, rewritten and stamped with its change', async () => {
    const { fetch } = publisher(
      [activity('Update', RECORD, '2026-01-02T00:00:00Z')],
      {
        [RECORD]: `<${RECORD}> <https://example.org/broader> <https://example.org/old/2> .\n`,
      },
    );

    const result = await harvest({
      stream: STREAM,
      directory,
      rewrite: new Map([
        ['https://example.org/new/', 'http://example.org/old/'],
      ]),
      fetch,
    });

    expect(result).toEqual({ applied: 1, failed: [] });
    expect(await readFile(fileOf(RECORD), 'utf8')).toBe(
      '<http://example.org/old/1> <https://example.org/broader> <https://example.org/old/2> .\n',
    );
    expect((await stat(fileOf(RECORD))).mtime).toEqual(
      new Date('2026-01-02T00:00:00Z'),
    );
    expect(await readFile(join(directory, 'checkpoint'), 'utf8')).toBe(
      '2026-01-02T00:00:00.000Z',
    );
    expect((await readdir(directory)).sort()).toEqual([
      'checkpoint',
      `${encodeURIComponent(RECORD)}.nt`,
    ]);
  });

  it('empties the file of a deleted record and of one that is gone', async () => {
    const gone = 'https://example.org/new/2';
    await writeFile(fileOf(RECORD), 'old');
    const before = new Date('2026-01-01T00:00:00Z');
    await utimes(fileOf(RECORD), before, before);
    const { fetch } = publisher([
      activity('Update', gone, '2026-01-01T00:00:00Z'),
      activity('Delete', RECORD, '2026-01-02T00:00:00Z'),
    ]);

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.applied).toBe(2);
    expect(await readFile(fileOf(RECORD), 'utf8')).toBe('');
    expect(await readFile(fileOf(gone), 'utf8')).toBe('');
  });

  it('fetches nothing the directory already has', async () => {
    const { fetch, requested } = publisher(
      [activity('Update', RECORD, '2026-01-02T00:00:00Z')],
      { [RECORD]: '' },
    );
    await harvest({ stream: STREAM, directory, fetch });
    requested.length = 0;

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.applied).toBe(0);
    expect(requested).toEqual([STREAM, PAGE]);
  });

  it('keeps the checkpoint when a record fails, to try it again', async () => {
    const { fetch } = publisher(
      [activity('Update', RECORD, '2026-01-02T00:00:00Z')],
      { [RECORD]: new Response('Down', { status: 503 }) },
    );

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.failed).toEqual([
      { id: RECORD, error: new Error(`${RECORD} answered HTTP 503`) },
    ]);
    expect(await readdir(directory)).toEqual([]);
  });

  it('stops, fetching no more records, when the publisher refuses the harvester', async () => {
    const other = 'https://example.org/new/2';
    const { fetch, requested } = publisher(
      [
        activity('Update', RECORD, '2026-01-02T00:00:00Z'),
        activity('Update', other, '2026-01-01T00:00:00Z'),
      ],
      {
        [RECORD]: new Response('Slow down', { status: 429 }),
        [other]: new Response('Slow down', { status: 429 }),
      },
    );

    await expect(harvest({ stream: STREAM, directory, fetch })).rejects.toThrow(
      'the publisher refuses the harvester',
    );
    expect(
      requested.filter((url) => url !== STREAM && url !== PAGE),
    ).toHaveLength(1);
    expect(await readdir(directory)).toEqual([]);
  });

  it('fails a record that is not N-Triples, to try it again', async () => {
    const { fetch } = publisher(
      [activity('Update', RECORD, '2026-01-02T00:00:00Z')],
      { [RECORD]: Response.json({ id: RECORD }) },
    );

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.failed).toEqual([
      { id: RECORD, error: new Error(`${RECORD} answered application/json`) },
    ]);
    expect(await readdir(directory)).toEqual([]);
  });

  it('fetches nothing again for a change stamped with milliseconds', async () => {
    const { fetch, requested } = publisher(
      [activity('Update', RECORD, '2026-01-02T00:00:00.123Z')],
      {
        [RECORD]: new Response('', {
          headers: { 'Content-Type': 'Application/N-Triples; charset=utf-8' },
        }),
      },
    );
    await harvest({ stream: STREAM, directory, fetch });
    requested.length = 0;

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.applied).toBe(0);
    expect(requested).toEqual([STREAM, PAGE]);
  });

  it('fetches no record at an address that is not public', async () => {
    const internal = 'http://10.0.0.5/record';
    const { fetch, requested } = publisher([
      activity('Update', internal, '2026-01-02T00:00:00Z'),
    ]);

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.failed).toHaveLength(1);
    expect(requested).not.toContain(internal);
  });

  it('reads the whole stream again when the checkpoint is unreadable', async () => {
    await writeFile(join(directory, 'checkpoint'), '');
    const { fetch } = publisher(
      [activity('Update', RECORD, '2026-01-02T00:00:00Z')],
      { [RECORD]: '' },
    );

    const result = await harvest({ stream: STREAM, directory, fetch });

    expect(result.applied).toBe(1);
    expect(await readFile(join(directory, 'checkpoint'), 'utf8')).toBe(
      '2026-01-02T00:00:00.000Z',
    );
  });
});
