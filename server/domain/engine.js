import { randomUUID } from 'node:crypto';
import {
  MODES, PHASES, CONTROLLER_STATUS, VEHICLE_TYPES,
} from './constants.js';
import {
  axisOfDirection, axisDirections, assertLegalTransition,
  assertNoConflictingGreens, phaseDurationMs,
} from './stateMachine.js';
import { chooseAxis } from './scheduler.js';

/**
 * JunctionEngine — one actor per junction.
 *
 * Concurrency strategy:
 *  1. All mutations funnel through `enqueue()` (a promise chain) → serialised ordering.
 *  2. Each mutation runs inside a single better-sqlite3 transaction → atomic durability.
 *  3. The junction row carries a `version` column, incremented on write and used in the
 *     UPDATE ... WHERE version = ? predicate → optimistic locking guards against a second
 *     process (e.g. a blue/green deploy overlap) writing stale state.
 *  4. No setTimeout/sleep inside request handlers. A single 250ms ticker per engine drives
 *     all time-based transitions, so crash recovery only needs `phase_ends_at`.
 */
export class JunctionEngine {
  constructor({ repo, bus, logger, state, vehicles }) {
    this.repo = repo;
    this.bus = bus;
    this.logger = logger;
    this.state = state;
    this.vehicles = vehicles;
    this._chain = Promise.resolve();
    this._dirty = true;
  }

  // ───────────────────────────── serialisation ─────────────────────────────

  enqueue(fn) {
    const result = this._chain.then(fn);
    this._chain = result.then(() => {}, () => {});
    return result;
  }

  _tx(fn) {
    return this.repo.db.transaction(fn)();
  }

  // ───────────────────────────── public API ────────────────────────────────

  ingest(event) {
    return this.enqueue(() => this._tx(() => this._ingest(event)));
  }

  manualGreenRequest({ axis, durationSeconds, requestedBy }) {
    return this.enqueue(() => this._tx(() => this._manualGreen({ axis, durationSeconds, requestedBy })));
  }

  returnToAutomatic({ requestedBy }) {
    return this.enqueue(() => this._tx(() => this._returnToAutomatic({ requestedBy })));
  }

  controllerAck({ commandId, status, delayMs }) {
    return this.enqueue(() => this._tx(() => this._ack({ commandId, status, delayMs })));
  }

  tick() {
    return this.enqueue(() => this._tx(() => this._tick()));
  }

  // ───────────────────────────── telemetry ─────────────────────────────────

  _ingest(evt) {
    const now = Date.now();

    if (this.repo.findEvent(evt.eventId)) {
      this._audit('TELEMETRY_DUPLICATE',
        `Duplicate event_id ${evt.eventId} ignored (idempotent)`,
        { eventId: evt.eventId, direction: evt.direction });
      return { outcome: 'DUPLICATE', deduplicated: true, snapshot: this.snapshot() };
    }

    const lastSeq = this.repo.lastSequence(evt.vehicleId);
    if (lastSeq !== null && evt.sequenceNo <= lastSeq) {
      this._recordEvent(evt, now, 'STALE');
      this._audit('TELEMETRY_STALE',
        `Out-of-order event ${evt.eventId} (seq ${evt.sequenceNo} <= ${lastSeq}) ignored`,
        { eventId: evt.eventId, direction: evt.direction });
      return { outcome: 'STALE', snapshot: this.snapshot() };
    }
    const gap = lastSeq !== null && evt.sequenceNo > lastSeq + 1;

    if (evt.type === 'VEHICLE_ARRIVED') return this._arrive(evt, now, gap);
    return this._clear(evt, now, gap);
  }

  _arrive(evt, now, gap) {
    this.repo.insertVehicle({
      junction_id: this.state.id,
      vehicle_id: evt.vehicleId,
      vehicle_type: evt.vehicleType,
      direction: evt.direction,
      sequence_no: evt.sequenceNo,
      arrived_at: evt.timestamp ?? now,
    });
    this.vehicles.push({
      vehicleId: evt.vehicleId,
      vehicleType: evt.vehicleType,
      direction: evt.direction,
      arrivedAt: evt.timestamp ?? now,
    });
    this._recordEvent(evt, now, gap ? 'ACCEPTED_GAP' : 'ACCEPTED');
    this._audit('QUEUE_ADDED',
      `${evt.vehicleType} ${evt.vehicleId} queued at ${evt.direction}`,
      { direction: evt.direction, data: { vehicleId: evt.vehicleId, gap } });

    if (evt.vehicleType === 'EMERGENCY') {
      this._emergencyPreempt(evt.direction, now);
    }

    this._advance(now);
    this._flush();
    return { outcome: gap ? 'ACCEPTED_GAP' : 'ACCEPTED', snapshot: this.snapshot() };
  }

  _clear(evt, now, gap) {
    const vehicle = this.repo.findWaitingByVehicleId(this.state.id, evt.vehicleId);
    if (!vehicle) {
      // Invariant: queues can never go below zero.
      this._recordEvent(evt, now, 'UNDERFLOW_IGNORED');
      this._audit('QUEUE_UNDERFLOW_IGNORED',
        `CLEARED for unknown vehicle ${evt.vehicleId} ignored — queue cannot go below 0`,
        { direction: evt.direction });
      return { outcome: 'UNDERFLOW_IGNORED', snapshot: this.snapshot() };
    }

    this.repo.markCleared(vehicle.id, now);
    this.vehicles = this.vehicles.filter((v) => v.vehicleId !== evt.vehicleId);
    this._recordEvent(evt, now, gap ? 'ACCEPTED_GAP' : 'ACCEPTED');
    this._audit('QUEUE_REMOVED', `${vehicle.vehicle_type} ${evt.vehicleId} cleared`,
      { direction: vehicle.direction });

    if (vehicle.vehicle_type === 'EMERGENCY' && this.state.mode === MODES.EMERGENCY) {
      const remainingEmergency = this.vehicles.some((v) => v.vehicleType === 'EMERGENCY');
      if (!remainingEmergency) {
        this._setMode(this.state.manual ? MODES.MANUAL : MODES.AUTOMATIC,
          'Emergency cleared — resuming normal operation');
      }
    }

    this._advance(now);
    this._flush();
    return { outcome: gap ? 'ACCEPTED_GAP' : 'ACCEPTED', snapshot: this.snapshot() };
  }

  _recordEvent(evt, now, outcome) {
    this.repo.insertEvent({
      event_id: evt.eventId,
      junction_id: this.state.id,
      vehicle_id: evt.vehicleId,
      vehicle_type: evt.vehicleType,
      direction: evt.direction,
      type: evt.type,
      sequence_no: evt.sequenceNo,
      event_ts: evt.timestamp ?? now,
      received_at: now,
      outcome,
    });
  }

  // ───────────────────────────── emergency ─────────────────────────────────

  _emergencyPreempt(direction, now) {
    const axis = axisOfDirection(direction, this.state.config.axes);
    this._audit('EMERGENCY_PREEMPTION',
      `Emergency vehicle on ${direction} — preempting for axis ${axis}`,
      { direction });

    if (this.state.mode === MODES.DEGRADED) {
      this._audit('EMERGENCY_BLOCKED',
        'Emergency registered while DEGRADED; fail-safe ALL_RED is retained',
        { direction });
      return;
    }
    this._setMode(MODES.EMERGENCY, 'Emergency preemption active');

    if (this.state.phase === PHASES.GREEN && this.state.activeAxis !== axis) {
      // Begin mandatory clearance immediately — never a direct GREEN -> GREEN switch.
      this._transitionTo(PHASES.YELLOW, now + this.state.config.yellowMs, now);
    } else if (this.state.phase === PHASES.ALL_RED) {
      this._advance(now, true);
    }
  }

  // ───────────────────────────── manual override ───────────────────────────

  _manualGreen({ axis, durationSeconds, requestedBy }) {
    const now = Date.now();
    const axes = this.state.config.axes;
    if (!axes.some((a) => a.id === axis)) {
      const err = new Error(`Unknown axis '${axis}' for junction ${this.state.id}`);
      err.status = 400;
      throw err;
    }
    if (this.state.mode === MODES.DEGRADED) {
      const err = new Error('Junction is DEGRADED — manual override rejected');
      err.status = 409;
      throw err;
    }

    const durationMs = (durationSeconds ?? this.state.config.manualOverrideMs / 1000) * 1000;

    if (this.state.manual && this.state.manual.axis !== axis && this.state.phase !== PHASES.GREEN) {
      this._audit('MANUAL_OVERRIDE_SUPERSEDED',
        `Pending override for ${this.state.manual.axis} superseded by ${axis}`,
        { direction: null });
    }

    this.state.manual = {
      axis,
      requestedBy: requestedBy ?? 'operator',
      grantedAt: now,
      expiresAt: now + durationMs,
    };

    if (this.state.mode !== MODES.EMERGENCY) this._setMode(MODES.MANUAL, `Manual green for ${axis}`);
    this._audit('MANUAL_OVERRIDE_SET',
      `Manual green requested for axis ${axis} for ${Math.round(durationMs / 1000)}s`,
      { direction: null });

    if (this.state.phase === PHASES.GREEN) {
      if (this.state.activeAxis === axis) {
        this.state.phaseEndsAt = this.state.manual.expiresAt; // extend
      } else {
        this.state.phaseEndsAt = now; // force clearance at next tick
      }
    }
    this._advance(now);
    this._flush();
    return this.snapshot();
  }

  _returnToAutomatic({ requestedBy }) {
    if (!this.state.manual) {
      return { ...this.snapshot(), notice: 'No active manual override' };
    }
    this._audit('MANUAL_OVERRIDE_RELEASED',
      `Operator ${requestedBy ?? 'operator'} returned junction to automatic`, {});
    this.state.manual = null;
    if (this.state.mode === MODES.MANUAL) {
      this._setMode(MODES.AUTOMATIC, 'Returned to automatic scheduling');
    }
    this._flush();
    return this.snapshot();
  }

  // ───────────────────────────── controller ────────────────────────────────

  _issueCommand(phase, axis, now) {
    const id = randomUUID();
    this.repo.insertCommand({
      id,
      junction_id: this.state.id,
      desired_state: JSON.stringify({ phase, axis }),
      issued_at: now,
      deadline_at: now + this.state.config.ackTimeoutMs,
    });
    this.state.desired = { phase, axis, commandId: id, issuedAt: now };
    this.state.pendingCommandId = id;
    this._audit('COMMAND_ISSUED', `Command ${id.slice(0, 8)} → ${phase}${axis ? `/${axis}` : ''}`,
      { direction: null, data: { commandId: id } });
    return id;
  }

  _ack({ commandId, status, delayMs }) {
    const now = Date.now();
    const cmd = this.repo.getCommand(commandId);
    if (!cmd || cmd.junction_id !== this.state.id) {
      const err = new Error(`Unknown command ${commandId} for junction ${this.state.id}`);
      err.status = 404;
      throw err;
    }
    if (cmd.status !== 'PENDING') {
      return { ...this.snapshot(), notice: `Command already ${cmd.status}` };
    }
    if (delayMs && delayMs > 0) {
      this.repo.scheduleAck(commandId, now + delayMs);
      this._audit('COMMAND_ACK_SCHEDULED',
        `Delayed ${status} for ${commandId.slice(0, 8)} in ${delayMs}ms`, {});
      this._flush();
      return { scheduled: true, at: now + delayMs, snapshot: this.snapshot() };
    }
    this._applyAck(cmd, status, now);
    this._flush();
    return this.snapshot();
  }

  _applyAck(cmd, status, now) {
    const desired = JSON.parse(cmd.desired_state);
    if (status === 'ACK') {
      this.repo.resolveCommand(cmd.id, 'ACKED', now);
      this.state.actual = { ...desired, at: now };
      this.state.controllerStatus = CONTROLLER_STATUS.ONLINE;
      this._audit('COMMAND_ACKED',
        `Controller ACKed ${cmd.id.slice(0, 8)} → ${desired.phase}${desired.axis ? `/${desired.axis}` : ''}`,
        { direction: null });
      if (this.state.mode === MODES.DEGRADED) {
        this._audit('DEGRADED_RECOVERED', 'Controller ACK received — leaving fail-safe', {});
        this._setMode(this.state.manual ? MODES.MANUAL : MODES.AUTOMATIC,
          'Recovered from DEGRADED');
      }
    } else if (status === 'NACK') {
      this.repo.resolveCommand(cmd.id, 'NACKED', now);
      this.state.controllerStatus = CONTROLLER_STATUS.NACKED;
      this._enterDegraded('Controller NACKed the command', now);
    } else if (status === 'OFFLINE') {
      this.repo.resolveCommand(cmd.id, 'OFFLINE', now);
      this.state.controllerStatus = CONTROLLER_STATUS.OFFLINE;
      this._enterDegraded('Controller reported OFFLINE', now);
    } else {
      const err = new Error(`Unsupported ACK status '${status}'`);
      err.status = 400;
      throw err;
    }
  }

  _enterDegraded(reason, now) {
    if (this.state.mode === MODES.DEGRADED) return;
    this._audit('DEGRADED_ENTERED', reason, {});
    this.state.mode = MODES.DEGRADED;
    this.state.phase = PHASES.ALL_RED;
    this.state.activeAxis = null;
    this.state.phaseEndsAt = null;
    this.state.desired = { phase: PHASES.ALL_RED, axis: null };
    this._issueCommand(PHASES.ALL_RED, null, now);
  }

  // ───────────────────────────── ticker ────────────────────────────────────

  _tick() {
    const now = Date.now();
    let changed = false;

    // 1. delayed ACKs that are now due
    for (const cmd of this.repo.dueAcks(this.state.id, now)) {
      this._applyAck(cmd, 'ACK', now);
      changed = true;
    }
    // 2. manual override expiry
    if (this.state.manual && now >= this.state.manual.expiresAt) {
      this._audit('MANUAL_OVERRIDE_EXPIRED',
        `Manual override for ${this.state.manual.axis} expired`, {});
      this.state.manual = null;
      if (this.state.mode === MODES.MANUAL) {
        this._setMode(MODES.AUTOMATIC, 'Manual override expired');
      }
      changed = true;
    }
    // 3. command timeouts → fail-safe
    const expired = this.repo.expiredCommands(this.state.id, now);
    if (expired.length && this.state.mode !== MODES.DEGRADED) {
      for (const cmd of expired) this.repo.resolveCommand(cmd.id, 'TIMEOUT', now);
      this._enterDegraded(
        `Controller did not respond within ${this.state.config.ackTimeoutMs}ms`, now);
      changed = true;
    }
    // 4. phase progression
    if (this._advance(now)) changed = true;

    if (changed) this._flush();
    return changed;
  }

  /** Drive the state machine forward if the current phase has elapsed. */
  _advance(now, force = false) {
    if (this.state.mode === MODES.DEGRADED) return false;
    if (!force && this.state.phaseEndsAt && now < this.state.phaseEndsAt) return false;

    switch (this.state.phase) {
      case PHASES.GREEN:
        this._transitionTo(PHASES.YELLOW,
          now + this.state.config.yellowMs, now);
        return true;

      case PHASES.YELLOW:
        this._transitionTo(PHASES.ALL_RED,
          now + this.state.config.allRedMs, now, { activeAxis: null });
        return true;

      case PHASES.ALL_RED: {
        const target = this._pickAxis(now);
        if (!target) {
          if (this.state.phaseEndsAt !== null) {
            this.state.phaseEndsAt = null;
            return true;
          }
          return false;
        }
        this._transitionTo(PHASES.GREEN, this._greenEndsAt(target, now), now,
          { activeAxis: target });
        return true;
      }
      default:
        return false;
    }
  }

  _greenEndsAt(axis, now) {
    if (this.state.mode === MODES.MANUAL && this.state.manual?.axis === axis) {
      return Math.min(now + this.state.config.greenMs, this.state.manual.expiresAt);
    }
    return now + this.state.config.greenMs;
  }

  _pickAxis(now) {
    const axes = this.state.config.axes;
    const byAxis = Object.fromEntries(axes.map((a) => [a.id, []]));
    for (const v of this.vehicles) {
      const axis = axisOfDirection(v.direction, axes);
      byAxis[axis].push(v);
    }

    if (this.state.mode === MODES.MANUAL && this.state.manual) {
      const manualAxis = this.state.manual.axis;
      if (byAxis[manualAxis]?.length) return manualAxis;
      if (this.state.mode === MODES.MANUAL) return manualAxis; // hold even when empty
    }

    const { axis } = chooseAxis({
      axes, vehiclesByAxis: byAxis, now, currentAxis: this.state.activeAxis,
    });
    return axis;
  }

  _transitionTo(phase, endsAt, now, { activeAxis } = {}) {
    const nextAxis = activeAxis !== undefined ? activeAxis : this.state.activeAxis;
    assertLegalTransition(this.state.phase, phase);
    assertNoConflictingGreens(phase, nextAxis, this.state.activeAxis);

    const prev = this.state.phase;
    this.state.phase = phase;
    this.state.phaseEndsAt = endsAt;
    this.state.activeAxis = nextAxis;
    this._issueCommand(phase, nextAxis, now);
    this._audit('PHASE_CHANGED', `${prev} → ${phase}${nextAxis ? ` on ${nextAxis}` : ''}`,
      { direction: null });
  }

  _setMode(mode, reason) {
    if (this.state.mode === mode) return;
    const prev = this.state.mode;
    this.state.mode = mode;
    this._audit('MODE_CHANGED', `${prev} → ${mode}: ${reason}`, {});
  }

  // ───────────────────────────── persistence / output ──────────────────────

  _audit(type, message, { direction = null, data = null } = {}) {
    this.repo.appendAudit({
      junction_id: this.state.id,
      ts: Date.now(),
      type,
      direction,
      mode: this.state.mode,
      phase: this.state.phase,
      message,
      data: data ? JSON.stringify(data) : null,
    });
  }

  _flush() {
    this.state.version += 1;
    this.repo.saveJunction(this.state);
    this._emit();
  }

  _emit() {
    this.bus.publish('junction', this.snapshot());
  }

  snapshot() {
    const now = Date.now();
    const axes = this.state.config.axes;
    const queues = {};
    for (const axis of axes) {
      queues[axis.id] = { count: 0, vehicles: [], directions: axis.directions };
    }
    for (const v of this.vehicles) {
      const axisId = axisOfDirection(v.direction, axes);
      queues[axisId].count += 1;
      queues[axisId].vehicles.push({
        vehicleId: v.vehicleId,
        vehicleType: v.vehicleType,
        direction: v.direction,
        waitedSeconds: Math.round((now - v.arrivedAt) / 1000),
      });
    }
    return {
      id: this.state.id,
      name: this.state.name,
      mode: this.state.mode,
      phase: this.state.phase,
      activeAxis: this.state.activeAxis,
      phaseEndsAt: this.state.phaseEndsAt,
      msRemaining: this.state.phaseEndsAt ? Math.max(0, this.state.phaseEndsAt - now) : null,
      desired: this.state.desired,
      actual: this.state.actual,
      controllerStatus: this.state.controllerStatus,
      manual: this.state.manual,
      axes,
      queues,
      totalWaiting: this.vehicles.length,
      version: this.state.version,
      serverTime: now,
    };
  }
}

// ───────────────────────────── factory / hydration ──────────────────────────

export function hydrateEngine({ repo, bus, logger, row }) {
  const state = {
    id: row.id,
    name: row.name,
    config: JSON.parse(row.config),
    mode: row.mode,
    phase: row.phase,
    activeAxis: row.active_axis,
    phaseEndsAt: row.phase_ends_at,
    desired: JSON.parse(row.desired_state),
    actual: JSON.parse(row.actual_state),
    controllerStatus: row.controller_status,
    manual: row.manual_override ? JSON.parse(row.manual_override) : null,
    version: row.version,
  };
  const vehicles = repo.waitingVehicles(row.id).map((v) => ({
    vehicleId: v.vehicle_id,
    vehicleType: v.vehicle_type,
    direction: v.direction,
    arrivedAt: v.arrived_at,
  }));
  return new JunctionEngine({ repo, bus, logger, state, vehicles });
}

export function validateVehicleType(type) {
  if (!VEHICLE_TYPES.includes(type)) {
    const err = new Error(`vehicle_type must be one of ${VEHICLE_TYPES.join(', ')}`);
    err.status = 400;
    throw err;
  }
}

export { phaseDurationMs, axisDirections };