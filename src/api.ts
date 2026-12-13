import type { Booking, HotelEvent, HotelStatus, Room } from "./types.js";

const BASE_URL = (process.env.HOTEL_API_BASE ??
  "https://ai-interview.azzurrohotels.com/api/hotel/v1").replace(/\/+$/, "");
const API_KEY = process.env.HOTEL_API_KEY;
const DRY_RUN = process.env.HOTEL_DRY_RUN === "1";

if (!API_KEY) {
  throw new Error("Missing HOTEL_API_KEY environment variable.");
}

function unwrapArray<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(obj[key])) return obj[key] as T[];
    }
    if (obj.data && typeof obj.data === "object") {
      return unwrapArray<T>(obj.data, keys);
    }
  }
  return [];
}

export class HotelApi {
  private requestTail: Promise<void> = Promise.resolve();
  private lastRequestAt = 0;

  private async pace(): Promise<void> {
    let release!: () => void;
    const previous = this.requestTail;
    this.requestTail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    const wait = Math.max(0, 220 - (Date.now() - this.lastRequestAt));
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    this.lastRequestAt = Date.now();
    release();
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    await this.pace(); // Stay comfortably below the challenge's 5 req/s limit.
    if (DRY_RUN && method === "POST") {
      console.log(`[DRY RUN] POST ${path}`, JSON.stringify(body));
      return {} as T;
    }

    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12_000)
    });

    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${path} failed (${response.status}): ${raw.slice(0, 500)}`);
    }
    if (!raw) return {} as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new Error(`Non-JSON response from ${path}: ${raw.slice(0, 300)}`);
    }
  }

  status(): Promise<HotelStatus> {
    return this.request("GET", "/status");
  }

  async rooms(): Promise<Room[]> {
    return unwrapArray<Room>(await this.request("GET", "/rooms"), ["rooms"]);
  }

  async bookings(): Promise<Booking[]> {
    return unwrapArray<Booking>(await this.request("GET", "/bookings"), ["bookings"]);
  }

  async events(after: number): Promise<HotelEvent[]> {
    const result = await this.request<unknown>("GET", `/events?after=${after}`);
    return unwrapArray<HotelEvent>(result, ["events"]);
  }

  assign(bookingId: string, room: number): Promise<unknown> {
    return this.request("POST", "/assign", { booking_id: bookingId, room });
  }

  clean(room: number): Promise<unknown> {
    return this.request("POST", "/clean", { room });
  }

  repair(room: number): Promise<unknown> {
    return this.request("POST", "/repair", { room });
  }

  reply(messageId: string, text: string, topics: string[], escalate: boolean): Promise<unknown> {
    return this.request("POST", "/reply", {
      message_id: messageId, text, topics, escalate
    });
  }
}
