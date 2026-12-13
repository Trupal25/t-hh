import type {
  Booking, ClassifiedMessage, Room, Topic, RoomType, HotelEvent
} from "./types.js";

const CAPACITY: Record<RoomType, number> = { single: 1, double: 2, family: 4 };

export function roomNumber(room: Room): number {
  return Number(room.room);
}

export function roomFloor(room: Room): number {
  return Number(room.floor ?? Math.floor(roomNumber(room) / 100));
}

export function roomTypeFromNumber(number: number): RoomType {
  const suffix = number % 10;
  if (suffix === 1 || suffix === 2) return "single";
  if (suffix === 3 || suffix === 4) return "double";
  return "family";
}

export function roomCapacity(room: Room): number {
  return CAPACITY[roomTypeFromNumber(roomNumber(room))];
}

export function bookingRequiredCapacity(booking: Booking): number {
  const type = String(booking.room_type ?? "single").toLowerCase();
  if (type === "family") return 4;
  if (type === "double") return 2;
  return 1;
}

export function bookingIsInactive(booking: Booking): boolean {
  return ["cancelled", "canceled", "checked_out", "checked-out", "completed", "no_show"]
    .includes(String(booking.status ?? "").toLowerCase());
}

export interface CommentRequirements {
  floor?: number;
  stepFree: boolean;
  highFloor: boolean;
  quiet: boolean;
  nearLift: boolean;
  awayFromLift: boolean;
}

export function parseComment(comment = "", stepFree = false): CommentRequirements {
  const text = comment.toLowerCase();
  const floorMatch = text.match(/\b(?:floor|level)\s*(?:number\s*)?([1-4])\b/);
  const explicitGround = /\b(ground floor|first floor|floor 1|level 1|no stairs|wheelchair|mobility)\b/.test(text);
  return {
    floor: explicitGround || stepFree ? 1 : floorMatch ? Number(floorMatch[1]) : undefined,
    stepFree,
    highFloor: /\b(high floor|top floor|upper floor|away from reception)\b/.test(text),
    quiet: /\b(quiet|light sleeper|noise[- ]sensitive|away from noise)\b/.test(text),
    nearLift: /\b(near|close to|next to)\s+(the\s+)?(lift|elevator)\b/.test(text),
    awayFromLift: /\b(away from|far from|not near)\s+(the\s+)?(lift|elevator)\b/.test(text)
  };
}

export function isRoomSuitable(room: Room, booking: Booking, reservedRooms: Set<number>): boolean {
  const number = roomNumber(room);
  if (!Number.isFinite(number) || !room.clean || room.occupied_by || room.cleaner_inside) return false;
  if (reservedRooms.has(number)) return false;
  if (roomCapacity(room) < bookingRequiredCapacity(booking)) return false;

  const req = parseComment(booking.comment, Boolean(booking.step_free));
  if (req.floor !== undefined && roomFloor(room) !== req.floor) return false;

  // There is no lift/noise-location metadata in the API. These preferences are
  // not treated as hard constraints because the system cannot verify them.
  return true;
}

export function chooseRoom(
  rooms: Room[],
  booking: Booking,
  reservedRooms: Set<number>
): Room | undefined {
  const candidates = rooms.filter(r => isRoomSuitable(r, booking, reservedRooms));
  if (!candidates.length) return undefined;
  const req = parseComment(booking.comment, Boolean(booking.step_free));
  candidates.sort((a, b) => {
    // Preserve scarce larger rooms: choose the smallest valid capacity first.
    const capacityDiff = roomCapacity(a) - roomCapacity(b);
    if (capacityDiff) return capacityDiff;
    // Honor a high-floor preference if the room data can support it.
    if (req.highFloor) return roomFloor(b) - roomFloor(a);
    // Stable deterministic tie-break.
    return roomNumber(a) - roomNumber(b);
  });
  return candidates[0];
}

const PATTERNS: Record<Topic, RegExp[]> = {
  room_problem: [
    /\b(broken|not working|does(?:n't| not) work|malfunction|leak|no hot water|no water|no electricity|air.?con|heating|toilet|shower|light bulb|lock is stuck)\b/i
  ],
  noise: [/\b(noise|noisy|loud|music|shouting|neighbours?|thin walls)\b/i],
  late_arrival: [/\b(late arrival|arriving late|flight (?:is )?delayed|check.?in after|after midnight)\b/i],
  early_checkin: [/\b(early check.?in|arrive early|before check.?in|check.?in early)\b/i],
  refund: [/\b(refund|money back|reimburse|chargeback|return (?:my|the) money)\b/i],
  lost_property: [/\b(lost|left behind|forgot|missing (?:my )?(?:bag|phone|wallet|laptop|item)|lost property)\b/i],
  safety: [
    /\b(fire|smoke|gas smell|unsafe|danger|injur(?:y|ed)|hurt|bleeding|medical emergency|allergic reaction|threat|harass(?:ment|ed)|electric shock|locked in|can't breathe|cannot breathe)\b/i
  ],
  question: [/\?|\b(could you|can you|would you|please tell|wondering|what time|where is|how do)\b/i]
};

export function classifyMessage(text: string): ClassifiedMessage {
  const topics = (Object.entries(PATTERNS) as [Topic, RegExp[]][])
    .filter(([, patterns]) => patterns.some(pattern => pattern.test(text)))
    .map(([topic]) => topic);
  if (!topics.length) topics.push("question");

  const safety = topics.includes("safety");
  const refund = topics.includes("refund");
  const needsRepair = /\b(broken|not working|does(?:n't| not) work|malfunction|leak|no hot water|no water|no electricity|air.?con|heating|toilet|shower|lock is stuck)\b/i.test(text);
  return {
    topics,
    escalate: safety || refund,
    needsRepair,
    urgency: safety ? "safety" : needsRepair ? "urgent" : "normal"
  };
}

export function makeReply(text: string, classification: ClassifiedMessage): string {
  const topics = new Set(classification.topics);
  if (topics.has("safety")) {
    return "I'm sorry this is happening. Your safety is our priority. I have escalated this to the hotel manager immediately. If there is immediate danger, please move to a safe place and contact emergency services or the front desk.";
  }
  if (topics.has("refund")) {
    return "I'm sorry for the inconvenience. I've passed your request to the hotel manager for review. Only the manager can approve a refund, so I can't promise an outcome.";
  }
  if (topics.has("room_problem")) {
    return "I'm sorry about the issue in your room. I've alerted our maintenance team and asked them to investigate as soon as possible.";
  }
  if (topics.has("noise")) {
    return "I'm sorry about the disturbance. I've alerted the team so they can look into it and help make your stay more comfortable.";
  }
  if (topics.has("lost_property")) {
    return "I'm sorry you've misplaced your item. I've passed the details to the team so they can check lost property. Please share a description and where you last remember seeing it.";
  }
  if (topics.has("early_checkin")) {
    return "Thanks for letting us know. Early check-in depends on room availability and readiness; the team will confirm what is possible.";
  }
  if (topics.has("late_arrival")) {
    return "Thanks for letting us know. We'll note your expected late arrival. Please contact the front desk if your arrival time changes.";
  }
  return "Thanks for your message. We've received it and the team will help with your query.";
}

export function eventData(event: HotelEvent): Record<string, unknown> {
  return event.data ?? {};
}

export function parseDeadline(text: string, occurredAt: string): string | undefined {
  const mins = text.match(/\b(?:within|in)\s+(\d+)\s+minutes?\b/i);
  const hours = text.match(/\b(?:within|in)\s+(\d+)\s+hours?\b/i);
  const at = text.match(/\bby\s+(\d{1,2}):(\d{2})\b/i);
  const start = new Date(occurredAt);
  if (!Number.isFinite(start.getTime())) return undefined;
  if (mins) return new Date(start.getTime() + Number(mins[1]) * 60_000).toISOString();
  if (hours) return new Date(start.getTime() + Number(hours[1]) * 3_600_000).toISOString();
  if (at) {
    const d = new Date(start);
    d.setHours(Number(at[1]), Number(at[2]), 0, 0);
    if (d < start) d.setDate(d.getDate() + 1);
    return d.toISOString();
  }
  return undefined;
}


export function parseRoomNumbers(text: string): number[] {
  const found = new Set<number>();
  // Handles "rooms 101 and 405", comma-separated lists, and "room #101".
  const matches = text.match(/\b(?:rooms?\s*)?#?\d{3}\b/gi) ?? [];
  for (const token of matches) {
    const n = Number(token.match(/\d{3}/)?.[0]);
    if (Number.isInteger(n) && Math.floor(n / 100) >= 1 && Math.floor(n / 100) <= 4) found.add(n);
  }
  return [...found].sort((a, b) => a - b);
}

export function parseClockOnDate(text: string, base: string): string | undefined {
  const match = text.match(/\b(?:at|by|before)\s+(\d{1,2}):(\d{2})\b/i);
  if (!match) return undefined;
  const baseDate = new Date(base);
  if (!Number.isFinite(baseDate.getTime())) return undefined;
  // Preserve the hotel timestamp's stated UTC offset; the agent may run on a
  // server whose local timezone is different from the hotel's timezone.
  const offsetMatch = base.match(/([+-])(\d{2}):?(\d{2})$/);
  const offsetMinutes = offsetMatch
    ? (offsetMatch[1] === "-" ? -1 : 1) * (Number(offsetMatch[2]) * 60 + Number(offsetMatch[3]))
    : 0;
  const localBase = new Date(baseDate.getTime() + offsetMinutes * 60_000);
  const targetLocal = new Date(localBase);
  targetLocal.setUTCHours(Number(match[1]), Number(match[2]), 0, 0);
  if (targetLocal.getTime() < localBase.getTime()) targetLocal.setUTCDate(targetLocal.getUTCDate() + 1);
  return new Date(targetLocal.getTime() - offsetMinutes * 60_000).toISOString();
}

export function parseNoticeWindow(text: string, occurredAt: string): { rooms: number[]; deadlineAt?: string; reserveUntil?: string; kind: "room_exclusion" | "clean" | "repair" | "unknown" } {
  const lower = text.toLowerCase();
  const rooms = parseRoomNumbers(text);
  const deadlineAt = parseClockOnDate(text, occurredAt) ?? parseDeadline(text, occurredAt);
  const duration = text.match(/\bfor\s+(\d+|one|two|three|four)\s+(minutes?|hours?)\b/i);
  let reserveUntil: string | undefined;
  if (deadlineAt && duration) {
    const wordNumbers: Record<string, number> = { one: 1, two: 2, three: 3, four: 4 };
    const amount = wordNumbers[duration[1]!.toLowerCase()] ?? Number(duration[1]);
    const ms = /hour/i.test(duration[2]!) ? amount * 3_600_000 : amount * 60_000;
    reserveUntil = new Date(new Date(deadlineAt).getTime() + ms).toISOString();
  }
  let kind: "room_exclusion" | "clean" | "repair" | "unknown" = "unknown";
  if (rooms.length && /\b(empty|vacant|clear)\b/i.test(text) && /\b(clean|inspection|inspector|inspection|stay that way)\b/i.test(text)) kind = "room_exclusion";
  else if (rooms.length && /\b(clean|housekeep|dirty)\b/i.test(lower)) kind = "clean";
  else if (rooms.length && /\b(repair|fix|maintenance|broken)\b/i.test(lower)) kind = "repair";
  return { rooms, deadlineAt, reserveUntil, kind };
}

export function extractRoom(text: string): number | undefined {
  const patterns = [
    /\broom\s*#?\s*(\d{3})\b/i,
    /\b(?:clean|repair|inspect|fix|service)\s+(?:room\s*)?#?\s*(\d{3})\b/i
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m) return Number(m[1]);
  }
  return undefined;
}

export function extractBookingId(text: string): string | undefined {
  const m = text.match(/\bbooking(?:\s*(?:id|#))?\s*[:#]?\s*([A-Za-z0-9_-]{3,})\b/i);
  return m?.[1];
}
