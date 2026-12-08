# Status announcements

Serves the announcements on the [NDE status page](https://status.netwerkdigitaalerfgoed.nl)
for one service at a time, so that service’s website can show them as a banner.

The status page covers all NDE services, and an UptimeRobot announcement has no
tags, so its title says which service it concerns: `[TN] Zoeken in de AAT werkt
niet` is for the Termennetwerk. The [infrastructure README](https://github.com/netwerk-digitaal-erfgoed/infrastructure#readme)
lists the prefixes.

Reading announcements from UptimeRobot takes an API key, which a website’s
browser code can’t hold. This service holds it, and answers websites directly
from the browser.

## API

### `GET /announcements?service=TN`

`service` is the title prefix without brackets, in capitals. The response lists
the announcements that are published and between their start and end date, with
the prefix removed from the title:

```json
[
  {
    "id": 12345,
    "title": "Zoeken in de AAT werkt niet",
    "content": "De AAT is onbereikbaar.\nWe zoeken het uit.",
    "kind": "issue"
  }
]
```

- `kind` is `issue`, `maintenance` or `info`, after the announcement’s type in
  UptimeRobot.
- `content` is plain text: show it as text, not HTML. A `<br>` typed in
  UptimeRobot becomes a newline, so keep line breaks when displaying it.
- The list is empty when there is nothing to announce, and also when UptimeRobot
  can’t be reached. A website can always show the response without handling
  errors.

Responses can be cached for a minute (`Cache-Control: max-age=60`), and every
origin may fetch them.

## How it works

The service fetches the status page’s announcements from the UptimeRobot v3 API
at most once a minute, for all services at once. UptimeRobot allows ten requests
a minute per account. After the first fetch, a request never waits for
UptimeRobot: an expired list is served while it refreshes in the background, and
when UptimeRobot fails or takes more than two seconds, the last list stays. Start
and end dates are checked on every request, so an announcement appears and
disappears on time.

## Configuration

| Variable                     | Required | Default     | Description                                  |
| ---------------------------- | -------- | ----------- | -------------------------------------------- |
| `UPTIMEROBOT_STATUS_PAGE_ID` | Yes      |             | ID of the UptimeRobot status page            |
| `UPTIMEROBOT_API_KEY`        | Yes      |             | Read-only UptimeRobot API key                |
| `HOST`                       | No       | `localhost` | Address to listen on; `0.0.0.0` in the image |
| `PORT`                       | No       | `3000`      | Port to listen on                            |

The service won’t start without the two UptimeRobot variables.

## Develop

```sh
UPTIMEROBOT_STATUS_PAGE_ID=891828 UPTIMEROBOT_API_KEY=… pnpm exec nx serve @netwerk-digitaal-erfgoed/status-announcements
```
