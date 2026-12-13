# CBIT Hotel Operations Agent — TypeScript, Algorithmic Edition

No LLM, no AI API, no runtime model calls. All decisions are made by deterministic rules.

## Requirements

- Node.js 20+
- npm
- Hotel API key

## Install

```bash
npm install
cp .env.example .env
```

Set `HOTEL_API_KEY` in your shell or `.env` (the project intentionally does not load `.env`; export variables yourself):

```bash
export HOTEL_API_KEY="YOUR_KEY"
```

Optional:

```bash
export HOTEL_API_BASE="https://ai-interview.azzurrohotels.com/api/hotel/v1"
export POLL_MS=1500
```

## Run

Development:

```bash
npm run dev
```

Compile and run:

```bash
npm run build
npm start
```

Dry-run POST actions:

```bash
HOTEL_DRY_RUN=1 npm run dev
```

Dry-run still reads the API, but prints instead of executing POST requests.

## Decision logic

- **Room assignment:** hard constraints for room type/capacity, step-free and explicit floor requirements. Scarce larger rooms are preserved by assigning the smallest suitable room. Step-free guests are allocated first, then earliest arrivals, then larger room requirements.
- **Comments:** parses explicit floor/ground-floor and accessibility requests. It does not pretend to know room characteristics (such as lift distance or noise level) that the API does not expose.
- **Cleaning:** only unoccupied, dirty rooms; maximum two concurrent cleaner jobs; relocation destinations and inspection rooms are prioritized, then upcoming room-type demand and checkout age. Each cleaning job is tracked against the four-hour deadline.
- **Repairs:** broken-room messages create a repair queue; earliest deadline first; only one active repair job at a time.
- **Messages:** regex-based multi-label classifier. Refund and safety topics always set `escalate=true`. Replies never promise refunds.
- **Notices:** deterministic parsing for multi-room inspection/exclusion notices, explicit cleaning notices, and repair notices. Inspection rooms are reserved through the stated window and current guests receive a persisted relocation plan. Ambiguous notices are logged for human review.
- **Persistence:** event cursor, replied message IDs, assignments, cleaning jobs, repair queue and notices are stored in `.hotel-state.json`.

## Important operational notes

1. The exercise description does not publish complete JSON examples for every endpoint or the injected notice. Verify actual response shapes in the first practice run.
2. Bookings refresh hourly. The agent reconciles bookings with live room data on each loop, but if the API's `room` field is stale, the server remains authoritative when it accepts/rejects an assignment.
3. The API exposes no room metadata for noise level or lift proximity. Such preferences cannot be guaranteed algorithmically without more data.
4. Notice parsing is deterministic and intentionally limited to supported patterns. Unsupported or ambiguous notices are flagged for immediate human review rather than guessed.
5. During a practice run, inspect the terminal and the hotel's "What just happened" feed. Adapt the rules to the actual event and notice vocabulary before the final run.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `HOTEL_API_KEY` | required | API bearer token |
| `HOTEL_API_BASE` | challenge URL | API base |
| `POLL_MS` | `1500` | polling interval |
| `HOTEL_DRY_RUN` | `0` | print POSTs instead of sending |
| `HOTEL_STATE_FILE` | `.hotel-state.json` | durable local state |

## Deterministic operations upgrades

This version adds:
- Multi-room inspection notice parsing (for example, "Rooms 101 and 405 must be empty and clean at 17:04 and stay that way for one hour").
- Temporary room reservations through the end of the notice window.
- Relocation planning that respects capacity, step-free/floor requirements, and existing room assignments.
- Dirty rooms can be selected as relocation destinations, but a move is only sent after the destination is reported clean and unoccupied.
- Cleaning prioritization based on upcoming unassigned booking demand, then checkout age.
- A persisted relocation plan so a move can wait for cleaning to finish.
- A serialized request pacer with a 220 ms minimum gap to stay below the API rate limit.

Important operational caveats:
- The agent assumes `/assign` can change the room on an existing booking. Verify this against the practice API before the scored run. If the API disallows reassignment, the agent will log a failed request rather than silently pretending the move succeeded.
- The API does not expose room noise/lift proximity, so those preferences cannot be guaranteed by the solver.
- Natural-language notices outside the deterministic patterns are logged for human review; this implementation deliberately does not guess at ambiguous instructions.
- The challenge API is the source of truth. Run practice tests and inspect logs; this code has not been validated against your live challenge account or its exact response payloads.

## Timestamp safety fix

The agent normalizes `hotel_time` before passing it into the schedulers. It accepts ISO timestamps and clock-only values such as `06:08`; if the API omits or returns an unusable value, it falls back to the last valid hotel timestamp (or the local clock on first startup). Cleaning-job timestamps loaded from persisted state are validated before use, so a malformed timestamp cannot crash the polling loop.

If you are replacing an already-running copy, stop the old process with `Ctrl+C`, replace the project files, and restart it. The agent keeps `.hotel-state.json`; if that file contains corrupt state from an earlier run, back it up and remove it before restarting.
# t-hh
