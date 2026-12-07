import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { hydrateEngine } from './engine.js';
import { MODES, PHASES, CONTROLLER_STATUS } from './constants.js';

export class JunctionRegistry {
  constructor({ repo, bus, logger }) {
    this.repo = repo;
    this.bus = bus;
    this.logger = logger;
    this.engines = new Map();
    this.tickHandle = null;
  }

  async boot() {
    const rows = this.repo.listJunctions();
    if (rows.length === 0) this._seed();

    for (const row of this.repo.listJunctions()) {
      const engine = hydrateEngine({ repo: this.repo, bus: this.bus, logger: this.logger, row });
      this._recover(engine);
      this.engines.set(engine.state.id, engine);
    }
    this._startTicker();
  }

  _seed() {
    this.create({
      id: config.seedJunction.id,
      name: config.seedJunction.name,
      axes: config.seedJunction.axes,
    });
  }

  /**
   * Crash recovery: any junction that was mid-command at shutdown cannot know whether the
   * PLC executed it. We therefore fail safe: force ALL_RED, re-issue the command and mark
   * DEGRADED until the controller ACKs. Phase timers are re-derived from `phase_ends_at`,
   * so a crash mid-GREEN simply resumes the remaining countdown (or completes immediately).
   */
  _recover(engine) {
    const pending = this.repo.pendingForJunction(engine.state.id);
    const now = Date.now();

    if (pending.length > 0) {
      for (const cmd of pending) this.repo.resolveCommand(cmd.id, 'TIMEOUT', now);
      engine.state.mode = MODES.DEGRADED;
      engine.state.phase = PHASES.ALL_RED;
      engine.state.activeAxis = null;
      engine.state.phaseEndsAt = null;
      engine.state.desired = { phase: PHASES.ALL_RED, axis: null };
      engine.state.controllerStatus = CONTROLLER_STATUS.DEGRADED;
      engine._issueCommand(PHASES.ALL_RED, null, now);
      engine._audit('RECOVERY_FAIL_SAFE',
        `Restarted with ${pending.length} unresolved command(s) — forced ALL_RED / DEGRADED`, {});
      engine._flush();
    } else if (engine.state.phaseEndsAt && now >= engine.state.phaseEndsAt) {
      engine._audit('RECOVERY_TIMER_EXPIRED',
        'Phase deadline elapsed during downtime — advancing immediately', {});
      engine._flush();
    }
  }

  _startTicker() {
    this.tickHandle = setInterval(() => {
      for (const engine of this.engines.values()) {
        engine.tick().catch((err) => this.logger.error({ err }, 'tick failed'));
      }
    }, config.tickMs);
    this.tickHandle.unref?.();
  }

  create({ id, name, axes }) {
    const junctionId = id || `junction-${randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const junctionConfig = { ...config.defaults, axes: axes ?? config.seedJunction.axes };
    const row = this.repo.insertJunction({
      id: junctionId,
      name: name || junctionId,
      config: JSON.stringify(junctionConfig),
      mode: MODES.AUTOMATIC,
      phase: PHASES.ALL_RED,
      active_axis: null,
      desired_state: JSON.stringify({ phase: PHASES.ALL_RED, axis: null }),
      actual_state: JSON.stringify({ phase: PHASES.ALL_RED, axis: null }),
      controller_status: CONTROLLER_STATUS.ONLINE,
      phase_ends_at: null,
      manual_override: null,
      version: 0,
      created_at: now,
      updated_at: now,
    });
    const engine = hydrateEngine({ repo: this.repo, bus: this.bus, logger: this.logger, row });
    engine._audit('JUNCTION_CREATED', `Junction ${junctionId} configured`, {});
    engine._flush();
    this.engines.set(junctionId, engine);
    return engine;
  }

  get(id) {
    return this.engines.get(id) ?? null;
  }

  list() {
    return [...this.engines.values()].map((e) => e.snapshot());
  }
}