# Change Discovery harvester

Harvests the records of a [IIIF Change Discovery](https://iiif.io/api/discovery/1.0/) stream into a directory, one N-Triples file per record, for a triple store to index. It runs once per call, as a Kubernetes CronJob: the first run reads the whole stream, and each later run reads only what changed since the one before. It knows nothing of the store that reads the files.

It runs the [Getty AAT](https://www.getty.edu/research/tools/vocabularies/aat/) harvest for the Network of Terms, since Getty publishes AAT as Linked Art.

## Configuration

| Variable    | Meaning                                                                                                                                                                                                                                                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STREAM`    | The URL of the stream, such as `https://data.getty.edu/vocab/activity-stream/type/type`.                                                                                                                                                                          |
| `DIRECTORY` | Where to keep the records.                                                                                                                                                                                                                                        |
| `REWRITE`   | Optional: IRI prefixes to replace in the records, as `from=to`, several separated by spaces. For AAT, `https://data.getty.edu/vocab/aat/=http://vocab.getty.edu/aat/`: Getty’s records name themselves by their new IRIs, but link to each other by the old ones. |

## The directory

- Each record is in a file named after its URI, encoded (`https%3A%2F%2Fdata.getty.edu%2Fvocab%2Faat%2F300011914.nt`). A file is replaced in one step, so a reader never sees half of one.
- An **empty file** stands for a deleted record. Index only the files that are not empty: `find "$DIRECTORY" -name '*.nt' -size +0 -exec cat {} +`.
- A file’s **modification time** is the time of the change last written to it; that is how the harvester knows what it already has. Nothing else may write to the directory or touch those times.
- `checkpoint` holds the time of the newest change the harvester has seen. It moves only when every record could be fetched, so a record that failed is tried again next time.

## Being polite

The harvester fetches at most two records at a time. Against Getty that came to about five a second, or 330 a minute, under its limit of 600 a minute. Nothing caps the rate itself, so a faster publisher gets more. When the publisher answers 403 or 429, the harvester cancels the requests in flight and stops without moving the checkpoint.

A run in which a record failed exits with status 1, so a record that keeps failing, and holds the checkpoint back, shows up as a failed Job.

## Run locally

```sh
pnpm exec nx build @netwerk-digitaal-erfgoed/change-discovery-harvester
STREAM=https://data.getty.edu/vocab/activity-stream/type/type \
  DIRECTORY=/tmp/aat \
  REWRITE=https://data.getty.edu/vocab/aat/=http://vocab.getty.edu/aat/ \
  node apps/change-discovery-harvester/dist/main.js
```
