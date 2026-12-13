import type {
  AgentState, Booking, HotelEvent, HotelMessage, RepairJob, Room, Topic
} from "./types.js";
import { HotelApi } from "./api.js";
import {
  bookingIsInactive, chooseRoom, classifyMessage, eventData, makeReply,
  parseDeadline, roomNumber, extractRoom, extractBookingId, parseNoticeWindow,
  roomCapacity, roomFloor, bookingRequiredCapacity, parseComment, isRoomSuitable
} from "./rules.js";
import { saveState } from "./state.js";

const log = (...args: unknown[]) => console.log(new Date().toISOString(), ...args);
const idOf = (v: unknown): string | undefined => v === undefined || v === null ? undefined : String(v);
const parseDate = (v: unknown): Date | undefined => {
  if (!v) return undefined;
  const d = new Date(String(v));
  return Number.isFinite(d.getTime()) ? d : undefined;
};

export class Operations {
  constructor(private api: HotelApi, private state: AgentState) {}

  async processEvents(events: HotelEvent[]): Promise<void> {
    for (const event of events) {
      const eventId = String(event.event_id);
      if (this.state.seenEventIds.includes(eventId)) continue;
      const data = eventData(event);
      log("EVENT", event.type, JSON.stringify(data));

      switch (event.type) {
        case "message.received":
          await this.handleMessage(data as unknown as HotelMessage);
          break;
        case "guest.checked_out": {
          const room = Number(data.room);
          if (Number.isFinite(room)) {
            this.state.checkoutTimes[String(room)] = event.occurred_at ?? new Date().toISOString();
          }
          const bookingId = idOf(data.booking_id);
          if (bookingId) {
            this.state.eventBookings[bookingId] = {
              ...(this.state.eventBookings[bookingId] ?? { booking_id: bookingId }),
              status: "checked_out"
            } as Booking;
            delete this.state.assignedBookingRooms[bookingId];
            this.state.arrivedBookingIds = this.state.arrivedBookingIds.filter(id => id !== bookingId);
          }
          break;
        }
        case "notice":
          await this.handleNotice(event);
          break;
        case "booking.created":
        case "guest.arrived": {
          const raw = (data.booking && typeof data.booking === "object" ? data.booking : data) as Record<string, unknown>;
          const bookingId = idOf(raw.booking_id);
          if (bookingId) {
            this.state.eventBookings[bookingId] = {
              ...(this.state.eventBookings[bookingId] ?? {}), ...raw, booking_id: bookingId
            } as unknown as Booking;
            if (event.type === "guest.arrived" && !this.state.arrivedBookingIds.includes(bookingId)) {
              this.state.arrivedBookingIds.push(bookingId);
            }
          }
          break;
        }
        case "booking.changed": {
          const bookingId = idOf(data.booking_id);
          const changes = (data.changes && typeof data.changes === "object" ? data.changes : data) as Record<string, unknown>;
          if (bookingId) {
            this.state.eventBookings[bookingId] = {
              ...(this.state.eventBookings[bookingId] ?? { booking_id: bookingId }),
              ...changes,
              booking_id: bookingId
            } as unknown as Booking;
          }
          break;
        }
        case "booking.cancelled": {
          const bookingId = idOf(data.booking_id);
          if (bookingId) {
            delete this.state.assignedBookingRooms[bookingId];
            delete this.state.eventBookings[bookingId];
          }
          break;
        }
        case "cleaning.finished": {
          const room = idOf(data.room);
          if (room) delete this.state.cleaningJobs[room];
          break;
        }
        case "repair.finished":
          this.state.activeRepair = null;
          break;
      }

      this.state.seenEventIds.push(eventId);
      this.state.seenEventIds = this.state.seenEventIds.slice(-1000);
      const numericId = Number(event.event_id);
      if (Number.isFinite(numericId)) this.state.eventCursor = Math.max(this.state.eventCursor, numericId);
      saveState(this.state);
    }
  }

  private async handleMessage(message: HotelMessage): Promise<void> {
    const messageId = idOf(message.message_id);
    if (!messageId || this.state.repliedMessageIds.includes(messageId)) return;

    const text = String(message.text ?? "");
    const classification = classifyMessage(text);
    const reply = makeReply(text, classification);
    await this.api.reply(
      messageId,
      reply,
      classification.topics as Topic[],
      classification.escalate
    );
    this.state.repliedMessageIds.push(messageId);

    if (classification.needsRepair && message.booking_id !== undefined) {
      const bookings = await this.api.bookings();
      const booking = bookings.find(b => String(b.booking_id) === String(message.booking_id));
      const room = booking?.room === undefined || booking.room === null ? undefined : Number(booking.room);
      if (room && Number.isFinite(room)) this.enqueueRepair(room, String(message.booking_id));
    }
    log("REPLIED", messageId, classification);
  }

  private enqueueRepair(room: number, bookingId: string): void {
    if (this.state.activeRepair?.room === room || this.state.repairQueue.some(j => j.room === room)) return;
    const requestedAt = this.state.lastHotelTime ?? new Date().toISOString();
    const deadlineAt = new Date(new Date(requestedAt).getTime() + 2 * 60 * 60_000).toISOString();
    this.state.repairQueue.push({ room, bookingId, requestedAt, deadlineAt });
    this.state.repairQueue.sort((a, b) => a.deadlineAt.localeCompare(b.deadlineAt));
  }

  private async handleNotice(event: HotelEvent): Promise<void> {
    const data = eventData(event);
    const text = String(data.text ?? event.text ?? "");
    const occurredAt = event.occurred_at ?? this.state.lastHotelTime ?? new Date().toISOString();
    const parsed = parseNoticeWindow(text, occurredAt);
    const notice = {
      eventId: String(event.event_id), text, occurredAt,
      deadlineAt: parsed.deadlineAt,
      reserveUntil: parsed.reserveUntil,
      rooms: parsed.rooms,
      kind: parsed.kind,
      handled: false
    };
    this.state.notices.push(notice);
    log("MANAGER NOTICE PARSED", JSON.stringify(notice));

    if (parsed.kind === "room_exclusion" && parsed.rooms.length && parsed.deadlineAt) {
      const until = parsed.reserveUntil ?? new Date(new Date(parsed.deadlineAt).getTime() + 60 * 60_000).toISOString();
      for (const room of parsed.rooms) {
        this.state.roomReservations = this.state.roomReservations.filter(r => !(r.room === room && r.noticeId === notice.eventId));
        this.state.roomReservations.push({ room, from: occurredAt, until, reason: text, noticeId: notice.eventId });
      }
      const [rooms, apiBookings] = await Promise.all([this.api.rooms(), this.api.bookings()]);
      await this.createRelocationPlans(this.mergeBookings(apiBookings), rooms, parsed.rooms, notice.eventId, occurredAt);
      notice.handled = true;
      log("ROOMS RESERVED FOR INSPECTION", parsed.rooms, "until", until);
    } else if (parsed.kind === "clean") {
      for (const room of parsed.rooms) {
        const current = this.state.cleaningJobs[String(room)];
        if (!current) await this.api.clean(room);
      }
      notice.handled = true;
    } else if (parsed.kind === "repair") {
      for (const room of parsed.rooms) {
        if (!this.state.repairQueue.some(j => j.room === room) && this.state.activeRepair?.room !== room) {
          this.state.repairQueue.push({ room, bookingId: "notice", requestedAt: occurredAt,
            deadlineAt: parsed.deadlineAt ?? new Date(new Date(occurredAt).getTime() + 2 * 60 * 60_000).toISOString() });
        }
      }
      this.state.repairQueue.sort((a, b) => a.deadlineAt.localeCompare(b.deadlineAt));
      notice.handled = true;
    } else {
      log("NOTICE NEEDS HUMAN REVIEW", text);
    }
  }

  private async createRelocationPlans(bookings: Booking[], rooms: Room[], blockedRooms: number[], noticeId: string, now: string): Promise<void> {
    const blocked = new Set(blockedRooms);
    const occupiedByBooking = new Map<number, Booking>();
    for (const booking of bookings) {
      if (bookingIsInactive(booking) || booking.room == null || booking.room === "") continue;
      const n = Number(booking.room);
      if (Number.isFinite(n)) occupiedByBooking.set(n, booking);
    }
    const reserved = new Set<number>();
    const nowMs = new Date(this.state.lastHotelTime ?? new Date().toISOString()).getTime();
    this.state.roomReservations = this.state.roomReservations.filter(r => new Date(r.until).getTime() > nowMs);
    for (const reservation of this.state.roomReservations) reserved.add(reservation.room);
    for (const plan of this.state.relocationPlans) reserved.add(plan.toRoom);
    for (const booking of bookings) {
      if (booking.room != null && booking.room !== "") {
        const n = Number(booking.room);
        if (Number.isFinite(n)) reserved.add(n);
      }
    }
    for (const plan of this.state.relocationPlans) reserved.add(plan.toRoom);
    for (const room of blocked) reserved.add(room);

    for (const fromRoom of blockedRooms) {
      const guestBooking = occupiedByBooking.get(fromRoom);
      if (!guestBooking) continue;
      const bookingId = String(guestBooking.booking_id);
      if (this.state.relocationPlans.some(p => p.bookingId === bookingId && p.noticeId === noticeId)) continue;
      // The current room is released from the reservation set, but all other
      // assigned rooms remain protected, including future arrivals.
      const candidates = rooms.filter(room => {
        const n = roomNumber(room);
        if (!Number.isFinite(n) || n === fromRoom || blocked.has(n) || reserved.has(n)) return false;
        if (room.occupied_by || room.cleaner_inside) return false;
        if (roomCapacity(room) < bookingRequiredCapacity(guestBooking)) return false;
        const req = parseComment(guestBooking.comment, Boolean(guestBooking.step_free));
        if (req.floor !== undefined && roomFloor(room) !== req.floor) return false;
        return true; // Dirty rooms are valid *future* destinations; clean them first.
      });
      candidates.sort((a, b) => {
        // Prefer a clean destination, then the smallest valid room, preserving family rooms.
        if (Boolean(a.clean) !== Boolean(b.clean)) return a.clean ? -1 : 1;
        return roomCapacity(a) - roomCapacity(b) || roomNumber(a) - roomNumber(b);
      });
      const destination = candidates[0];
      if (!destination) {
        log("NO RELOCATION DESTINATION", bookingId, "from", fromRoom);
        continue;
      }
      const toRoom = roomNumber(destination);
      this.state.relocationPlans.push({ bookingId, fromRoom, toRoom, noticeId, createdAt: now });
      reserved.add(toRoom);
      log("RELOCATION PLANNED", bookingId, fromRoom, "->", toRoom, destination.clean ? "(ready)" : "(clean first)");
    }
  }

  async processRelocations(bookings: Booking[], rooms: Room[]): Promise<void> {
    const byId = new Map(bookings.map(b => [String(b.booking_id), b]));
    for (const plan of [...this.state.relocationPlans]) {
      const booking = byId.get(plan.bookingId);
      const destination = rooms.find(r => roomNumber(r) === plan.toRoom);
      const source = rooms.find(r => roomNumber(r) === plan.fromRoom);
      if (!booking || bookingIsInactive(booking)) {
        this.state.relocationPlans = this.state.relocationPlans.filter(p => p !== plan);
        continue;
      }
      // Already moved (for example, the API accepted a previous request).
      if (Number(booking.room) === plan.toRoom) {
        this.state.relocationPlans = this.state.relocationPlans.filter(p => p !== plan);
        continue;
      }
      if (!destination || !destination.clean || destination.occupied_by || destination.cleaner_inside) continue;
      // Do not steal a destination that became assigned to another booking.
      const claimed = bookings.some(b => String(b.booking_id) !== plan.bookingId && !bookingIsInactive(b) && Number(b.room) === plan.toRoom);
      if (claimed) {
        log("RELOCATION DESTINATION CLAIMED; MANUAL REVIEW", plan);
        continue;
      }
      await this.api.assign(plan.bookingId, plan.toRoom);
      this.state.assignedBookingRooms[plan.bookingId] = plan.toRoom;
      if (source) source.occupied_by = null;
      this.state.relocationPlans = this.state.relocationPlans.filter(p => p !== plan);
      log("GUEST RELOCATED", plan.bookingId, plan.fromRoom, "->", plan.toRoom);
    }
  }

  mergeBookings(apiBookings: Booking[]): Booking[] {
    const merged = new Map<string, Booking>();
    for (const booking of apiBookings) merged.set(String(booking.booking_id), booking);
    // Event data is newer than the hourly booking snapshot; overlay it.
    for (const [id, eventBooking] of Object.entries(this.state.eventBookings)) {
      merged.set(id, { ...(merged.get(id) ?? {} as Booking), ...eventBooking, booking_id: id });
    }
    return [...merged.values()];
  }

  async allocateRooms(bookings: Booking[], rooms: Room[]): Promise<void> {
    // Existing assignments from the authoritative booking report reserve rooms,
    // including future arrivals. This prevents two bookings receiving one room.
    const reserved = new Set<number>();
    const nowMs = new Date(this.state.lastHotelTime ?? new Date().toISOString()).getTime();
    this.state.roomReservations = this.state.roomReservations.filter(r => new Date(r.until).getTime() > nowMs);
    for (const reservation of this.state.roomReservations) reserved.add(reservation.room);
    for (const plan of this.state.relocationPlans) reserved.add(plan.toRoom);
    for (const assignedRoom of Object.values(this.state.assignedBookingRooms)) reserved.add(assignedRoom);
    for (const booking of bookings) {
      if (booking.room !== undefined && booking.room !== null && booking.room !== "") {
        const n = Number(booking.room);
        if (Number.isFinite(n)) reserved.add(n);
      }
    }

    // Clear stale local reservation records only when booking no longer exists.
    const bookingIds = new Set(bookings.map(b => String(b.booking_id)));
    for (const id of Object.keys(this.state.assignedBookingRooms)) {
      if (!bookingIds.has(id)) delete this.state.assignedBookingRooms[id];
    }

    const waiting = bookings
      .filter(b => {
        if (bookingIsInactive(b) || !b.room_type || !(b.room === undefined || b.room === null || b.room === "")) return false;
        const id = String(b.booking_id);
        const status = String(b.status ?? "").toLowerCase();
        if (this.state.arrivedBookingIds.includes(id) || /arriv|wait|check.?in/.test(status)) return true;
        const arrival = parseDate(b.arrival_time);
        // Avoid assigning rooms to distant future reservations. Assign now when
        // the guest is due within ten minutes, or when no arrival timestamp exists.
        return !arrival || arrival.getTime() <= nowMs + 10 * 60_000;
      })
      .sort((a, b) => {
        // Step-free guests first because their valid room pool is smaller.
        const step = Number(Boolean(b.step_free)) - Number(Boolean(a.step_free));
        if (step) return step;
        const aTime = parseDate(a.arrival_time)?.getTime() ?? Number.MAX_SAFE_INTEGER;
        const bTime = parseDate(b.arrival_time)?.getTime() ?? Number.MAX_SAFE_INTEGER;
        if (aTime !== bTime) return aTime - bTime;
        // Family bookings are harder to fit, so place them before small bookings.
        const cap = (x: Booking) => x.room_type === "family" ? 4 : x.room_type === "double" ? 2 : 1;
        return cap(b) - cap(a);
      });

    for (const booking of waiting) {
      const bookingId = String(booking.booking_id);
      const candidate = chooseRoom(rooms, booking, reserved);
      if (!candidate) {
        log("NO SUITABLE ROOM YET", bookingId, booking.guest ?? "");
        continue;
      }
      const room = roomNumber(candidate);
      await this.api.assign(bookingId, room);
      reserved.add(room);
      this.state.assignedBookingRooms[bookingId] = room;
      // Optimistically reserve this room for subsequent assignments this cycle.
      candidate.clean = false;
      log("ASSIGNED", bookingId, "->", room);
    }
  }

  async scheduleCleaning(rooms: Room[], now: Date, bookings: Booking[] = []): Promise<void> {
    // Defensive boundary: never let malformed hotel timestamps crash the whole poll cycle.
    const safeNow = now instanceof Date && Number.isFinite(now.getTime()) ? now :
      parseDate(this.state.lastHotelTime) ?? new Date();
    now = safeNow;
    const jobs = this.state.cleaningJobs;

    // Reconcile completed jobs from the event stream/live room state.
    for (const room of rooms) {
      const key = String(roomNumber(room));
      const job = jobs[key];
      // A stale room snapshot can still say clean immediately after dispatch.
      // Only reconcile from the room flag after a full cleaning window elapsed;
      // cleaning.finished events remove jobs immediately above.
      const startedAt = job ? parseDate(job.startedAt) : undefined;
      if (job && !startedAt) {
        log("DROPPING CLEANING JOB WITH INVALID START TIME", key, job.startedAt);
        delete jobs[key];
      } else if (room.clean && job && startedAt && now.getTime() - startedAt.getTime() >= 30 * 60_000) {
        delete jobs[key];
      }
    }

    const activeRooms = new Set(
      rooms.filter(r => Boolean(r.cleaner_inside)).map(r => String(roomNumber(r)))
    );
    // Count both API-reported cleaner occupancy and locally dispatched jobs.
    // This avoids over-dispatch if the room snapshot lags immediately after POST.
    for (const [key, job] of Object.entries(jobs)) {
      const startedAt = parseDate(job.startedAt);
      if (!startedAt) {
        log("DROPPING CLEANING JOB WITH INVALID START TIME", key, job.startedAt);
        delete jobs[key];
        continue;
      }
      const age = now.getTime() - startedAt.getTime();
      if (!activeRooms.has(key) && age > 40 * 60_000) delete jobs[key];
    }
    const locallyActive = Object.keys(jobs);
    const activeCount = new Set([...activeRooms, ...locallyActive]).size;
    const capacity = Math.max(0, 2 - activeCount);
    if (!capacity) return;

    const dirty = rooms.filter(r =>
      !r.clean && !r.occupied_by && !r.cleaner_inside && !jobs[String(roomNumber(r))]
    );

    // Score dirty rooms by operational urgency and future demand. A dirty
    // family room is valuable when an unassigned family booking is approaching.
    const upcoming = bookings.filter(b => !bookingIsInactive(b) && (b.room == null || b.room === ""));
    const demandScore = (room: Room): number => {
      const number = roomNumber(room);
      const type = roomCapacity(room);
      const arrivals = upcoming.filter(b => bookingRequiredCapacity(b) === type);
      const arrivalScore = arrivals.reduce((score, b) => {
        const arrival = parseDate(b.arrival_time)?.getTime() ?? now.getTime();
        const hours = Math.max(0, (arrival - now.getTime()) / 3_600_000);
        return score + 100 / (1 + hours);
      }, 0);
      const relocationTarget = this.state.relocationPlans.some(p => p.toRoom === number) ? 10_000 : 0;
      const inspectionRoom = this.state.roomReservations.some(r => r.room === number && new Date(r.until).getTime() > now.getTime()) ? 5_000 : 0;
      return arrivalScore + relocationTarget + inspectionRoom;
    };
    dirty.sort((a, b) => {
      const ta = this.state.checkoutTimes[String(roomNumber(a))] ?? "9999";
      const tb = this.state.checkoutTimes[String(roomNumber(b))] ?? "9999";
      return demandScore(b) - demandScore(a) || ta.localeCompare(tb) || roomNumber(a) - roomNumber(b);
    });

    for (const room of dirty.slice(0, capacity)) {
      const number = roomNumber(room);
      await this.api.clean(number);
      const startedAt = now.toISOString();
      jobs[String(number)] = {
        room: number,
        startedAt,
        deadlineAt: new Date(now.getTime() + 4 * 60 * 60_000).toISOString()
      };
      log("CLEANING STARTED", number);
    }
  }

  async scheduleRepair(rooms: Room[], now: Date): Promise<void> {
    if (this.state.activeRepair) {
      // Repair completion event is the strongest signal. Also reconcile from time.
      const started = new Date(this.state.activeRepair.requestedAt).getTime();
      if (now.getTime() - started >= 45 * 60_000) this.state.activeRepair = null;
    }
    if (this.state.activeRepair || !this.state.repairQueue.length) return;

    this.state.repairQueue.sort((a, b) => a.deadlineAt.localeCompare(b.deadlineAt));
    const job = this.state.repairQueue[0]!;
    const room = rooms.find(r => roomNumber(r) === job.room);
    if (!room) {
      log("REPAIR ROOM NOT FOUND", job.room);
      return;
    }
    // Do not send the repair person into an occupied room only if the room has
    // no occupant? The task explicitly requires repairs for guest room faults;
    // occupied guest rooms are valid. cleaner_inside is irrelevant to repairs.
    await this.api.repair(job.room);
    this.state.repairQueue.shift();
    this.state.activeRepair = { ...job, requestedAt: now.toISOString() };
    log("REPAIR STARTED", job.room);
  }
}
