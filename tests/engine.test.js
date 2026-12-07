import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/db/index.js';
import { createRepositories } from '../server/db/repositories.js';
import { JunctionRegistry } from '../server/domain/registry.js';
import { bus } from '../server/services/bus.js';
import { chooseAxis, scoreAxis } from '../server/domain/scheduler.js';
import { assertLegalTransition } from '../server/domain/stateMachine.js';

const silent = { error() {}, log() {}, warn() {} };

function setup() {
  const db = openDatabase(':memory:');
  const repo = createRepositories(db);
  const registry = new JunctionRegistry({ repo, bus, logger: silent });
  registry.create({ id: 'j1', name: 'Junction A' });
  return { db, repo, registry, engine: registry.get('j1') };
}

let seq = 1;
const arrival = (engine, vehicleId, vehicleType, direction) =>
  engine.ingest({
    eventId: `e-${seq}`, vehicleId, vehicleType, direction,
    sequenceNo: seq++, type: 'VEHICLE_ARRIVED', timestamp: Date.now(),
  });

test('duplicate event_id is deduplicated and does not double-count the queue', async () => {
  const { engine } = setup();
  const evt = {
    eventId: 'dup-1', vehicleId: 'v1', vehicleType: 'TRUCK', direction: 'NORTH',
    sequenceNo: 1, type: 'VEHICLE_ARRIVED', timestamp: Date.now(),
  };
  await engine.ingest(evt);
  const res = await engine.ingest(evt);
  assert.equal(res.outcome, 'DUPLICATE');
  assert.equal(engine.snapshot().totalWaiting, 1);
});

test('out-of-order sequence numbers are rejected as stale', async () => {
  const { engine } = setup();
  await engine.ingest({ eventId: 'o1', vehicleId: 'v9', vehicleType: 'TRUCK',
    direction: 'NORTH', sequenceNo: 5, type: 'VEHICLE_ARRIVED', timestamp: Date.now() });
  const res = await engine.ingest({ eventId: 'o2', vehicleId: 'v9', vehicleType: 'TRUCK',
    direction: 'NORTH', sequenceNo: 3, type: 'VEHICLE_ARRIVED', timestamp: Date.now() });
  assert.equal(res.outcome, 'STALE');
});

test('clearing an unknown vehicle never drives the queue negative', async () => {
  const { engine } = setup();
  const res = await engine.ingest({ eventId: 'u1', vehicleId: 'ghost', vehicleType: 'TRUCK',
    direction: 'SOUTH', sequenceNo: 1, type: 'VEHICLE_CLEARED', timestamp: Date.now() });
  assert.equal(res.outcome, 'UNDERFLOW_IGNORED');
  assert.equal(engine.snapshot().totalWaiting, 0);
});

test('phase machine forbids GREEN -> GREEN', () => {
  assert.throws(() => assertLegalTransition('GREEN', 'GREEN'), /Illegal phase transition/);
  assert.doesNotThrow(() => assertLegalTransition('GREEN', 'YELLOW'));
});

test('scheduler prefers emergency demand over a larger low-priority queue', () => {
  const now = Date.now();
  const axes = [{ id: 'NS', directions: ['NORTH', 'SOUTH'] }, { id: 'EW', directions: ['EAST', 'WEST'] }];
  const { axis } = chooseAxis({
    axes, now, currentAxis: null,
    vehiclesByAxis: {
      NS: Array.from({ length: 6 }, () => ({ vehicleType: 'FORKLIFT', arrivedAt: now - 5000 })),
      EW: [{ vehicleType: 'EMERGENCY', arrivedAt: now }],
    },
  });
  assert.equal(axis, 'EW');
});

test('starvation bonus accumulates for a long-waiting axis', () => {
  const now = Date.now();
  const fresh = scoreAxis('NS', [{ vehicleType: 'TRUCK', arrivedAt: now }], now);
  const starved = scoreAxis('NS', [{ vehicleType: 'TRUCK', arrivedAt: now - 200_000 }], now);
  assert.ok(starved.score > fresh.score);
  assert.ok(starved.parts.starvation > 0);
});

test('NACK drives the junction into DEGRADED / ALL_RED fail-safe', async () => {
  const { engine } = setup();
  await arrival(engine, 't1', 'TRUCK', 'NORTH');
  await engine.tick();
  const commandId = engine.snapshot().desired.commandId;
  await engine.controllerAck({ commandId, status: 'NACK' });
  const snap = engine.snapshot();
  assert.equal(snap.mode, 'DEGRADED');
  assert.equal(snap.phase, 'ALL_RED');
});

test('concurrent arrivals are serialised and all land in the queue', async () => {
  const { engine } = setup();
  await Promise.all(
    Array.from({ length: 5 }, (_, i) => arrival(engine, `c${i}`, 'TRUCK', 'NORTH'))
  );
  assert.equal(engine.snapshot().totalWaiting, 5);
});