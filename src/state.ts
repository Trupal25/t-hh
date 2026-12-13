import { existsSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import type { AgentState } from "./types.js";

const STATE_PATH = process.env.HOTEL_STATE_FILE ?? ".hotel-state.json";

export function initialState(): AgentState {
  return {
    eventCursor: 0,
    seenEventIds: [],
    arrivedBookingIds: [],
    repliedMessageIds: [],
    assignedBookingRooms: {},
    cleaningJobs: {},
    repairQueue: [],
    activeRepair: null,
    notices: [],
    roomReservations: [],
    relocationPlans: [],
    checkoutTimes: {},
    eventBookings: {}
  };
}

export function loadState(): AgentState {
  if (!existsSync(STATE_PATH)) return initialState();
  try {
    return { ...initialState(), ...JSON.parse(readFileSync(STATE_PATH, "utf8")) } as AgentState;
  } catch (error) {
    console.error("State file could not be parsed; starting fresh.", error);
    return initialState();
  }
}

export function saveState(state: AgentState): void {
  const tmp = `${STATE_PATH}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_PATH);
}
