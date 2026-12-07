import express from 'express';

const snakeOrCamel = (body, snake, camel) => body[camel] ?? body[snake];

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

export function createApi({ registry, repo, bus }) {
  const router = express.Router();

  // ── junctions ────────────────────────────────────────────────────────────
  router.get('/junctions', (req, res) => {
    res.json({ junctions: registry.list() });
  });

  router.post('/junctions', (req, res, next) => {
    try {
      const { id, name, axes } = req.body ?? {};
      if (!id && !name) throw badRequest('Provide at least "name" or "id" for the new junction');
      if (registry.get(id)) throw badRequest(`Junction ${id} already exists`);
      const engine = registry.create({ id, name, axes });
      res.status(201).json({ junction: engine.snapshot() });
    } catch (err) { next(err); }
  });

  router.get('/junctions/:id', (req, res, next) => {
    const engine = registry.get(req.params.id);
    if (!engine) return next(Object.assign(new Error('Junction not found'), { status: 404 }));
    res.json({ junction: engine.snapshot() });
  });

  // ── telemetry ────────────────────────────────────────────────────────────
  router.post('/telemetry/events', async (req, res, next) => {
    try {
      const b = req.body ?? {};
      const eventId = snakeOrCamel(b, 'event_id', 'eventId');
      const vehicleId = snakeOrCamel(b, 'vehicle_id', 'vehicleId');
      const vehicleType = snakeOrCamel(b, 'vehicle_type', 'vehicleType');
      const sequenceNo = Number(snakeOrCamel(b, 'sequence_no', 'sequenceNo'));
      const type = snakeOrCamel(b, 'type', 'type') ?? b.event_type;
      const junctionId = snakeOrCamel(b, 'junction_id', 'junctionId');
      const direction = b.direction;
      const timestamp = b.timestamp ? Date.parse(b.timestamp) || Number(b.timestamp) : Date.now();

      if (!eventId) throw badRequest('event_id is required');
      if (!vehicleId) throw badRequest('vehicle_id is required');
      if (!['VEHICLE_ARRIVED', 'VEHICLE_CLEARED'].includes(type)) {
        throw badRequest('type must be VEHICLE_ARRIVED or VEHICLE_CLEARED');
      }
      if (!Number.isFinite(sequenceNo) || sequenceNo < 0) {
        throw badRequest('sequence_no must be a non-negative integer');
      }

      const engine = registry.get(junctionId ?? registry.list()[0]?.id);
      if (!engine) return next(Object.assign(new Error('Junction not found'), { status: 404 }));

      const result = await engine.ingest({
        eventId, vehicleId, vehicleType, direction, sequenceNo, type, timestamp,
      });
      res.status(200).json({
        outcome: result.outcome,
        deduplicated: result.deduplicated ?? false,
        junction: result.snapshot,
      });
    } catch (err) { next(err); }
  });

  // ── operator commands ────────────────────────────────────────────────────
  router.post('/junctions/:id/commands', async (req, res, next) => {
    try {
      const engine = registry.get(req.params.id);
      if (!engine) return next(Object.assign(new Error('Junction not found'), { status: 404 }));

      const { type, axis, durationSeconds, requestedBy } = req.body ?? {};
      if (type === 'MANUAL_GREEN_REQUEST') {
        if (!axis) throw badRequest('axis is required for MANUAL_GREEN_REQUEST');
        const snapshot = await engine.manualGreenRequest({ axis, durationSeconds, requestedBy });
        return res.json({ junction: snapshot });
      }
      if (type === 'RETURN_TO_AUTOMATIC') {
        const snapshot = await engine.returnToAutomatic({ requestedBy });
        return res.json({ junction: snapshot });
      }
      throw badRequest(`Unsupported command type '${type}'`);
    } catch (err) { next(err); }
  });

  // ── controller simulation ────────────────────────────────────────────────
  router.post('/controller/ack', async (req, res, next) => {
    try {
      const b = req.body ?? {};
      const junctionId = snakeOrCamel(b, 'junction_id', 'junctionId');
      const commandId = snakeOrCamel(b, 'command_id', 'commandId');
      const status = b.status;
      const delayMs = Number(b.delayMs ?? b.delay_ms ?? 0);

      if (!junctionId) throw badRequest('junction_id is required');
      if (!commandId) throw badRequest('command_id is required');
      if (!['ACK', 'NACK', 'OFFLINE'].includes(status)) {
        throw badRequest('status must be ACK, NACK or OFFLINE');
      }

      const engine = registry.get(junctionId);
      if (!engine) return next(Object.assign(new Error('Junction not found'), { status: 404 }));

      const snapshot = await engine.controllerAck({ commandId, status, delayMs });
      res.json(snapshot);
    } catch (err) { next(err); }
  });

  // ── audit history ────────────────────────────────────────────────────────
  router.get('/junctions/:id/history', (req, res, next) => {
    const engine = registry.get(req.params.id);
    if (!engine) return next(Object.assign(new Error('Junction not found'), { status: 404 }));
    const { type, direction, mode, limit, before } = req.query;
    const rows = repo.queryAudit({
      junctionId: req.params.id,
      type: type || undefined,
      direction: direction || undefined,
      mode: mode || undefined,
      limit: Math.min(Number(limit) || 100, 500),
      before: before ? Number(before) : undefined,
    });
    res.json({
      entries: rows.map((r) => ({
        id: r.id,
        ts: r.ts,
        type: r.type,
        direction: r.direction,
        mode: r.mode,
        phase: r.phase,
        message: r.message,
        data: r.data ? JSON.parse(r.data) : null,
      })),
      nextBefore: rows.length ? rows[rows.length - 1].id : null,
    });
  });

  // ── realtime stream (SSE) ────────────────────────────────────────────────
  router.get('/stream', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');

    const send = (snapshot) => {
      if (req.query.junctionId && req.query.junctionId !== snapshot.id) return;
      res.write(`event: junction\ndata: ${JSON.stringify(snapshot)}\n\n`);
    };
    bus.on('junction', send);

    const keepAlive = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => {
      clearInterval(keepAlive);
      bus.off('junction', send);
    });

    for (const snapshot of registry.list()) send(snapshot);
  });

  router.get('/health', (req, res) => {
    res.json({ status: 'ok', junctions: registry.engines.size, uptime: process.uptime() });
  });

  return router;
}