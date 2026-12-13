import { HotelApi } from "./api.js";
import { loadState, saveState } from "./state.js";
import { Operations } from "./operations.js";
import type { HotelEvent } from "./types.js";

const POLL_MS = Number(process.env.POLL_MS ?? 1500);
const api = new HotelApi();
const state = loadState();
const operations = new Operations(api, state);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function resolveHotelTime(raw: unknown, previous?: string): Date {
  if (raw !== undefined && raw !== null && String(raw).trim()) {
    const value = String(raw).trim();
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;

    // Handle clock-only hotel times such as "06:08" or "06:08:30".
    const clock = value.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (clock) {
      const base = previous ? new Date(previous) : new Date();
      if (Number.isFinite(base.getTime())) {
        base.setHours(Number(clock[1]), Number(clock[2]), Number(clock[3] ?? 0), 0);
        return base;
      }
    }
  }

  const prior = previous ? new Date(previous) : undefined;
  return prior && Number.isFinite(prior.getTime()) ? prior : new Date();
}

function isFinished(status: Record<string, unknown>): boolean {
  return status.finished === true ||
    ["finished", "complete", "completed"].includes(String(status.status ?? "").toLowerCase());
}

async function tick(): Promise<boolean> {
  const status = await api.status();
  if (isFinished(status)) {
    console.log("Hotel day finished.");
    return false;
  }

  // Some challenge responses expose hotel_time as a clock-only value (e.g. "06:08")
  // rather than a full ISO timestamp. Never pass an Invalid Date into operations.
  const hotelTime = resolveHotelTime(status.hotel_time, state.lastHotelTime);
  state.lastHotelTime = hotelTime.toISOString();

  const events: HotelEvent[] = await api.events(state.eventCursor);
  await operations.processEvents(events);

  // Re-fetch live state after event processing and before any operational actions.
  const [rooms, apiBookings] = await Promise.all([api.rooms(), api.bookings()]);
  const bookings = operations.mergeBookings(apiBookings);
  await operations.processRelocations(bookings, rooms);
  await operations.allocateRooms(bookings, rooms);

  // Refresh rooms after assignments; never dispatch cleaning into an occupied room.
  const refreshedRooms = await api.rooms();
  await operations.scheduleCleaning(refreshedRooms, hotelTime, bookings);
  await operations.scheduleRepair(refreshedRooms, hotelTime);

  saveState(state);
  return true;
}

async function main(): Promise<void> {
  console.log("CBIT Hotel Agent (algorithmic mode)");
  console.log(`Polling every ${POLL_MS}ms. Dry run=${process.env.HOTEL_DRY_RUN === "1"}`);
  let failures = 0;

  while (true) {
    try {
      const keepGoing = await tick();
      failures = 0;
      if (!keepGoing) break;
    } catch (error) {
      failures++;
      console.error("Cycle failed; state retained and retrying:", error);
      await sleep(Math.min(10_000, POLL_MS * Math.max(1, failures)));
    }
    await sleep(POLL_MS);
  }
}

process.on("SIGINT", () => {
  console.log("\nStopping agent; saving state.");
  saveState(state);
  process.exit(0);
});

main().catch(error => {
  console.error(error);
  process.exit(1);
});
