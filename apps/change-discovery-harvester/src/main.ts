import { harvest } from './harvest';

/**
 * Harvest a stream once, as a Kubernetes CronJob runs it. See the README for
 * its configuration.
 */
async function main() {
  const stream = process.env.STREAM;
  const directory = process.env.DIRECTORY;
  if (!stream || !directory) {
    throw new Error('Set STREAM and DIRECTORY.');
  }
  const rewrite = new Map(
    (process.env.REWRITE ?? '')
      .split(/\s+/)
      .filter((pair) => pair !== '')
      .map((pair): [string, string] => {
        const separator = pair.indexOf('=');
        if (separator <= 0 || separator === pair.length - 1) {
          throw new Error(`REWRITE holds ${pair}, not from=to.`);
        }
        return [pair.slice(0, separator), pair.slice(separator + 1)];
      }),
  );

  const started = Date.now();
  const { applied, failed } = await harvest({ stream, directory, rewrite });
  for (const { id, error } of failed) {
    console.warn(`Could not harvest ${id}: ${String(error)}`);
  }
  console.log(
    `Harvested ${applied} records from ${stream} in ${Math.round((Date.now() - started) / 1000)} s` +
      (failed.length > 0
        ? `; ${failed.length} failed and are tried again next time`
        : ''),
  );
  // Records that fail on every run would hold the checkpoint back unnoticed.
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
