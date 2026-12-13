export type RoomType = "single" | "double" | "family";
export type Topic =
  | "room_problem" | "noise" | "late_arrival" | "early_checkin"
  | "refund" | "lost_property" | "safety" | "question";

export interface ApiEnvelope<T> {
  hotel_time?: string;
  data?: T;
  [key: string]: unknown;
}

export interface Room {
  room: number | string;
  floor?: number;
  type?: string;
  occupied_by?: string | number | null;
  clean: boolean;
  cleaner_inside?: boolean;
}

export interface Booking {
  booking_id: string | number;
  guest?: string;
  room_type?: string;
  children?: number;
  step_free?: boolean;
  nights?: number;
  status?: string;
  room?: number | string | null;
  comment?: string;
  arrival_time?: string;
  checkout_due?: string;
  [key: string]: unknown;
}

export interface HotelEvent {
  event_id: number | string;
  type: string;
  occurred_at?: string;
  data?: Record<string, unknown>;
  text?: string;
}

export interface HotelMessage {
  message_id: string | number;
  booking_id?: string | number;
  text: string;
}

export interface ClassifiedMessage {
  topics: Topic[];
  escalate: boolean;
  needsRepair: boolean;
  urgency: "safety" | "urgent" | "normal";
}

export interface RepairJob {
  room: number;
  bookingId: string;
  requestedAt: string;
  deadlineAt: string;
}

export interface CleaningJob {
  room: number;
  startedAt: string;
  deadlineAt: string;
}

export interface Notice {
  eventId: string;
  text: string;
  occurredAt: string;
  deadlineAt?: string;
  reserveUntil?: string;
  rooms?: number[];
  kind?: "room_exclusion" | "clean" | "repair" | "unknown";
  handled: boolean;
}

export interface RelocationPlan {
  bookingId: string;
  fromRoom: number;
  toRoom: number;
  noticeId: string;
  createdAt: string;
}

export interface RoomReservation {
  room: number;
  from: string;
  until: string;
  reason: string;
  noticeId: string;
}

export interface AgentState {
  eventCursor: number;
  seenEventIds: string[];
  arrivedBookingIds: string[];
  repliedMessageIds: string[];
  assignedBookingRooms: Record<string, number>;
  cleaningJobs: Record<string, CleaningJob>;
  repairQueue: RepairJob[];
  activeRepair: RepairJob | null;
  notices: Notice[];
  roomReservations: RoomReservation[];
  relocationPlans: RelocationPlan[];
  checkoutTimes: Record<string, string>;
  eventBookings: Record<string, Booking>;
  lastHotelTime?: string;
}

export interface HotelStatus {
  finished?: boolean;
  status?: string;
  hotel_time?: string;
  [key: string]: unknown;
}
