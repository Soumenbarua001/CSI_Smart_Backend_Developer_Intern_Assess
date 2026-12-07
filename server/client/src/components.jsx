import React, { useState } from 'react';

const MODE_TONE = {
  AUTOMATIC: 'ok', MANUAL: 'warn', EMERGENCY: 'danger', DEGRADED: 'danger',
};
const PHASE_TONE = { GREEN: 'ok', YELLOW: 'warn', ALL_RED: 'danger' };

export function Banner({ message, tone = 'danger', onDismiss }) {
  return (
    <div className={`banner banner-${tone}`}>
      <span>{message}</span>
      {onDismiss && <button onClick={onDismiss} aria-label="Dismiss">✕</button>}
    </div>
  );
}

function Badge({ children, tone = 'neutral' }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function IntersectionView({ snapshot }) {
  const { queues, axes, desired, actual, phase, mode, controllerStatus } = snapshot;
  const desiredAxis = desired?.axis;
  const actualAxis = actual?.axis;

  const armClass = (axisId) => {
    if (desiredAxis === axisId) return 'arm desired';
    return 'arm';
  };

  return (
    <div className="intersection">
      <div className="intersection-head">
        <div>
          <h2>{snapshot.name}</h2>
          <div className="badges">
            <Badge tone={MODE_TONE[mode]}>{mode}</Badge>
            <Badge tone={PHASE_TONE[phase]}>{phase}</Badge>
            <Badge tone={controllerStatus === 'ONLINE' ? 'ok' : 'danger'}>
              CTRL {controllerStatus}
            </Badge>
            {snapshot.msRemaining !== null && (
              <Badge tone="neutral">{(snapshot.msRemaining / 1000).toFixed(1)}s left</Badge>
            )}
          </div>
        </div>
        <div className="desired-actual">
          <div>
            <span className="label">Desired</span>
            <strong>{desired?.phase ?? '—'}{desired?.axis ? ` / ${desired.axis}` : ''}</strong>
          </div>
          <div>
            <span className="label">Actual</span>
            <strong className={desiredAxis !== actualAxis ? 'mismatch' : ''}>
              {actual?.phase ?? '—'}{actual?.axis ? ` / ${actual.axis}` : ''}
            </strong>
          </div>
        </div>
      </div>

      <div className="diagram">
        <div className="road horizontal" />
        <div className="road vertical" />
        <div className="hub" />
        {axes.map((axis) => {
          const q = queues[axis.id] ?? { count: 0, vehicles: [] };
          const isHorizontal = axis.id === 'EW';
          return axis.directions.map((direction, idx) => {
            const pos = isHorizontal
              ? (direction === 'EAST' ? 'arm arm-right' : 'arm arm-left')
              : (direction === 'NORTH' ? 'arm arm-top' : 'arm arm-bottom');
            const waiting = q.vehicles.filter((v) => v.direction === direction);
            return (
              <div key={direction} className={`${pos} ${desiredAxis === axis.id ? 'desired' : ''}`}>
                <div className="arm-label">{direction}</div>
                <div className="light" data-state={desiredAxis === axis.id ? phase : 'ALL_RED'} />
                <div className="queue">
                  {waiting.length === 0 && <span className="empty">—</span>}
                  {waiting.slice(0, 4).map((v) => (
                    <span key={v.vehicleId} className={`chip chip-${v.vehicleType}`}
                          title={`${v.vehicleId} · ${v.waitedSeconds}s`}>
                      {v.vehicleType === 'EMERGENCY' ? '🚨' :
                       v.vehicleType === 'TRUCK' ? '🚚' :
                       v.vehicleType === 'FORKLIFT' ? '🚜' : '🚗'}
                    </span>
                  ))}
                  {waiting.length > 4 && <span className="chip more">+{waiting.length - 4}</span>}
                </div>
              </div>
            );
          });
        })}
      </div>

      <div className="queue-summary">
        {axes.map((axis) => {
          const q = queues[axis.id] ?? { count: 0 };
          const emergency = q.vehicles.some((v) => v.vehicleType === 'EMERGENCY');
          return (
            <div key={axis.id} className={`axis-card ${desiredAxis === axis.id ? 'active' : ''}`}>
              <span className="axis-name">{axis.id}</span>
              <span className="axis-count">{q.count} waiting</span>
              {emergency && <Badge tone="danger">EMERGENCY</Badge>}
              {snapshot.manual?.axis === axis.id && <Badge tone="warn">MANUAL</Badge>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ControlPanel({ snapshot, directions, busy, onTelemetry, onCommand, onAck, onStress }) {
  const [vehicleType, setVehicleType] = useState('TRUCK');
  const [direction, setDirection] = useState(directions[0] ?? 'NORTH');
  const [manualAxis, setManualAxis] = useState(snapshot.axes?.[0]?.id ?? 'NS');
  const [duration, setDuration] = useState(60);
  const [lastVehicle, setLastVehicle] = useState('');

  const spawn = async () => {
    const vehicleId = `${vehicleType.slice(0, 3)}-${Date.now() % 100000}`;
    await onTelemetry('VEHICLE_ARRIVED', { vehicleId, vehicleType, direction });
    setLastVehicle(vehicleId);
  };

  const clear = async () => {
    if (!lastVehicle) return;
    await onTelemetry('VEHICLE_CLEARED', { vehicleId: lastVehicle, vehicleType, direction });
  };

  const emergency = async () => {
    const vehicleId = `EMG-${Date.now() % 100000}`;
    await onTelemetry('VEHICLE_ARRIVED', { vehicleId, vehicleType: 'EMERGENCY', direction });
    setLastVehicle(vehicleId);
  };

  const commandId = snapshot.desired?.commandId;

  return (
    <div className="controls">
      <h2>Operator &amp; Simulation</h2>

      <fieldset disabled={!!busy.stress}>
        <legend>Vehicle simulation</legend>
        <div className="row">
          <select value={vehicleType} onChange={(e) => setVehicleType(e.target.value)}>
            {['TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE', 'EMERGENCY'].map((t) => (
              <option key={t} value={t}>{t.replace('_', ' ')}</option>
            ))}
          </select>
          <select value={direction} onChange={(e) => setDirection(e.target.value)}>
            {directions.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
        <div className="row">
          <button className="btn primary" onClick={spawn} disabled={busy[`VEHICLE_ARRIVED:${lastVehicle}`]}>
            Arrive
          </button>
          <button className="btn" onClick={clear} disabled={!lastVehicle || !!busy.clear}>
            Clear {lastVehicle || '—'}
          </button>
        </div>
        <button className="btn danger wide" onClick={emergency} disabled={busy.emergency}>
          🚨 Emergency preemption
        </button>
      </fieldset>

      <fieldset>
        <legend>Manual override</legend>
        <div className="row">
          <select value={manualAxis} onChange={(e) => setManualAxis(e.target.value)}>
            {snapshot.axes?.map((a) => (
              <option key={a.id} value={a.id}>{a.id} ({a.directions.join('/')})</option>
            ))}
          </select>
          <input type="number" min="5" max="600" value={duration}
                 onChange={(e) => setDuration(Number(e.target.value))} />
        </div>
        <div className="row">
          <button
            className="btn primary"
            disabled={busy.command}
            onClick={() => onCommand({ type: 'MANUAL_GREEN_REQUEST', axis: manualAxis, durationSeconds: duration })}
          >
            Request green
          </button>
          <button
            className="btn"
            disabled={busy.command || !snapshot.manual}
            onClick={() => onCommand({ type: 'RETURN_TO_AUTOMATIC' })}
          >
            Return to auto
          </button>
        </div>
      </fieldset>

      <fieldset>
        <legend>Controller response <code>{commandId ? commandId.slice(0, 8) : 'no pending'}</code></legend>
        <div className="row">
          <button className="btn ok" disabled={!commandId || busy['ack:ACK']} onClick={() => onAck('ACK')}>ACK</button>
          <button className="btn warn" disabled={!commandId || busy['ack:NACK']} onClick={() => onAck('NACK')}>NACK</button>
          <button className="btn danger" disabled={!commandId || busy['ack:OFFLINE']} onClick={() => onAck('OFFLINE')}>OFFLINE</button>
        </div>
        <button className="btn wide" disabled={!commandId} onClick={() => onAck('ACK', 2500)}>
          Delayed ACK (2.5s) — exceeds timeout window
        </button>
      </fieldset>

      <button className="btn stress wide" onClick={onStress} disabled={busy.stress}>
        {busy.stress ? 'Firing…' : '⚡ Concurrent stress test (5 events)'}
      </button>
    </div>
  );
}

export function AuditLog({ entries, filters, onFilters, directions, onRefresh }) {
  const set = (key) => (e) => onFilters({ ...filters, [key]: e.target.value });

  return (
    <div className="audit">
      <div className="audit-head">
        <h2>Audit &amp; Event History</h2>
        <button className="btn small" onClick={onRefresh}>Refresh</button>
      </div>
      <div className="filters">
        <select value={filters.type} onChange={set('type')}>
          <option value="">All event types</option>
          {['PHASE_CHANGED', 'MODE_CHANGED', 'COMMAND_ISSUED', 'COMMAND_ACKED',
            'COMMAND_TIMEOUT', 'DEGRADED_ENTERED', 'DEGRADED_RECOVERED',
            'EMERGENCY_PREEMPTION', 'MANUAL_OVERRIDE_SET', 'MANUAL_OVERRIDE_EXPIRED',
            'QUEUE_ADDED', 'QUEUE_REMOVED', 'TELEMETRY_DUPLICATE', 'TELEMETRY_STALE',
            'QUEUE_UNDERFLOW_IGNORED', 'RECOVERY_FAIL_SAFE'].map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <select value={filters.direction} onChange={set('direction')}>
          <option value="">All directions</option>
          {directions.map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        <select value={filters.mode} onChange={set('mode')}>
          <option value="">All modes</option>
          {['AUTOMATIC', 'MANUAL', 'EMERGENCY', 'DEGRADED'].map((m) => (
            <option key={m} value={m}>{m}</option>
          ))}
        </select>
      </div>
      <div className="audit-rows">
        {entries.length === 0 && <div className="empty-row">No audit entries match the filters.</div>}
        {entries.map((e) => (
          <div key={e.id} className={`audit-row audit-${e.type}`}>
            <span className="ts">{new Date(e.ts).toLocaleTimeString()}</span>
            <span className="type">{e.type}</span>
            <span className="mode">{e.mode}</span>
            <span className="phase">{e.phase}</span>
            <span className="msg">{e.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function JunctionManager({ junctions, activeId, onSelect, onCreate, busy }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
    await onCreate({ id, name: name.trim() });
    setName('');
    setCreating(false);
  };

  return (
    <div className="junction-manager">
      <select value={activeId ?? ''} onChange={(e) => onSelect(e.target.value)}>
        {junctions.map((j) => <option key={j.id} value={j.id}>{j.name}</option>)}
      </select>
      {creating ? (
        <form onSubmit={submit} className="inline-form">
          <input autoFocus placeholder="Junction B" value={name}
                 onChange={(e) => setName(e.target.value)} />
          <button className="btn small primary" disabled={busy}>Create</button>
          <button type="button" className="btn small" onClick={() => setCreating(false)}>✕</button>
        </form>
      ) : (
        <button className="btn small" onClick={() => setCreating(true)}>+ Junction</button>
      )}
    </div>
  );
}