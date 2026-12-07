import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import {
  IntersectionView, ControlPanel, AuditLog, JunctionManager, Banner,
} from './components.jsx';

let seqCounter = Date.now();

export default function App() {
  const [junctions, setJunctions] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  const [history, setHistory] = useState([]);
  const [filters, setFilters] = useState({ type: '', direction: '', mode: '' });
  const [error, setError] = useState(null);
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState({});
  const [loading, setLoading] = useState(true);
  const esRef = useRef(null);

  const flash = useCallback((msg) => {
    setError(msg);
    setTimeout(() => setError(null), 6000);
  }, []);

  const withBusy = useCallback(async (key, fn) => {
    setBusy((b) => ({ ...b, [key]: true }));
    try { return await fn(); }
    catch (err) { flash(err.message); throw err; }
    finally { setBusy((b) => ({ ...b, [key]: false })); }
  }, [flash]);

  // ── initial load ────────────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        const { junctions: list } = await api.listJunctions();
        setJunctions(list);
        if (list.length) setActiveId(list[0].id);
      } catch (err) {
        flash(`Cannot reach backend: ${err.message}`);
      } finally {
        setLoading(false);
      }
    })();
  }, [flash]);

  // ── realtime subscription ───────────────────────────────────────────────
  useEffect(() => {
    if (!activeId) return undefined;
    const es = new EventSource(`/api/stream?junctionId=${activeId}`);
    esRef.current = es;

    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.addEventListener('junction', (e) => {
      const data = JSON.parse(e.data);
      if (data.id === activeId) setSnapshot(data);
    });

    return () => { es.close(); esRef.current = null; };
  }, [activeId]);

  // ── polling fallback (SSE may be blocked by a proxy) ────────────────────
  useEffect(() => {
    if (live || !activeId) return undefined;
    const timer = setInterval(async () => {
      try {
        const { junction } = await api.getJunction(activeId);
        setSnapshot(junction);
        setError(null);
      } catch { /* keep last snapshot */ }
    }, 2000);
    return () => clearInterval(timer);
  }, [live, activeId]);

  // ── history ─────────────────────────────────────────────────────────────
  const loadHistory = useCallback(async () => {
    if (!activeId) return;
    try {
      const { entries } = await api.history(activeId, { ...filters, limit: 150 });
      setHistory(entries);
    } catch (err) { flash(err.message); }
  }, [activeId, filters, flash]);

  useEffect(() => { loadHistory(); }, [loadHistory]);
  useEffect(() => {
    const t = setInterval(loadHistory, 3000);
    return () => clearInterval(t);
  }, [loadHistory]);

  const sendTelemetry = useCallback((type, { vehicleId, vehicleType, direction }) => {
    if (!activeId) return Promise.resolve();
    const key = `${type}:${vehicleId}`;
    return withBusy(key, async () => {
      const res = await api.telemetry({
        junction_id: activeId,
        event_id: `${type}-${vehicleId}-${seqCounter++}`,
        vehicle_id: vehicleId,
        vehicle_type: vehicleType,
        direction,
        type,
        sequence_no: seqCounter,
        timestamp: new Date().toISOString(),
      });
      if (res.junction) setSnapshot(res.junction);
      return res;
    });
  }, [activeId, withBusy]);

  const sendCommand = useCallback((body) => {
    if (!activeId) return Promise.resolve();
    return withBusy('command', async () => {
      const res = await api.command(activeId, body);
      if (res.junction) setSnapshot(res.junction);
      return res;
    });
  }, [activeId, withBusy]);

  const sendAck = useCallback((status, delayMs = 0) => {
    if (!activeId || !snapshot?.desired?.commandId) return Promise.resolve();
    return withBusy(`ack:${status}`, () =>
      api.ack({
        junction_id: activeId,
        command_id: snapshot.desired.commandId,
        status,
        delayMs,
      }).then((res) => { if (res.id) setSnapshot(res); return res; })
    );
  }, [activeId, snapshot, withBusy]);

  /** Fires 4–5 near-simultaneous events so race handling is visually verifiable. */
  const runStressTest = useCallback(async () => {
    if (!activeId) return;
    const ts = Date.now();
    const burst = [
      { type: 'VEHICLE_ARRIVED', vehicle_type: 'TRUCK', direction: 'NORTH' },
      { type: 'VEHICLE_ARRIVED', vehicle_type: 'EMERGENCY', direction: 'EAST' },
      { type: 'VEHICLE_ARRIVED', vehicle_type: 'FORKLIFT', direction: 'SOUTH' },
      { type: 'MANUAL', axis: 'EW' },
      { type: 'VEHICLE_ARRIVED', vehicle_type: 'EMPLOYEE_VEHICLE', direction: 'WEST' },
    ];
    await withBusy('stress', async () => {
      await Promise.allSettled(burst.map((item, i) => {
        if (item.type === 'MANUAL') {
          return api.command(activeId, { type: 'MANUAL_GREEN_REQUEST', axis: item.axis, durationSeconds: 45 });
        }
        const vehicleId = `STRESS-${ts}-${i}`;
        return api.telemetry({
          junction_id: activeId,
          event_id: `stress-${vehicleId}`,
          vehicle_id: vehicleId,
          vehicle_type: item.vehicle_type,
          direction: item.direction,
          type: 'VEHICLE_ARRIVED',
          sequence_no: ts + i,
          timestamp: new Date().toISOString(),
        });
      }));
      const { junction } = await api.getJunction(activeId);
      setSnapshot(junction);
    });
  }, [activeId, withBusy]);

  const createJunction = useCallback((payload) =>
    withBusy('create', async () => {
      const { junction } = await api.createJunction(payload);
      const { junctions: list } = await api.listJunctions();
      setJunctions(list);
      setActiveId(junction.id);
    }), [withBusy]);

  const directions = useMemo(
    () => (snapshot?.axes ?? []).flatMap((a) => a.directions),
    [snapshot]
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="dot" data-live={live} />
          <h1>Bay Interlock <span>Operator Console</span></h1>
        </div>
        <JunctionManager
          junctions={junctions}
          activeId={activeId}
          onSelect={setActiveId}
          onCreate={createJunction}
          busy={busy.create}
        />
      </header>

      {error && <Banner message={error} onDismiss={() => setError(null)} />}
      {!live && !loading && <Banner tone="warn" message="Live stream disconnected — polling fallback active." />}

      {loading ? (
        <div className="loading">Loading junction state…</div>
      ) : !snapshot ? (
        <div className="loading">No junction selected.</div>
      ) : (
        <main className="grid">
          <section className="panel span-2">
            <IntersectionView snapshot={snapshot} />
          </section>

          <section className="panel">
            <ControlPanel
              snapshot={snapshot}
              directions={directions}
              busy={busy}
              onTelemetry={sendTelemetry}
              onCommand={sendCommand}
              onAck={sendAck}
              onStress={runStressTest}
            />
          </section>

          <section className="panel span-3">
            <AuditLog
              entries={history}
              filters={filters}
              onFilters={setFilters}
              directions={directions}
              onRefresh={loadHistory}
            />
          </section>
        </main>
      )}
    </div>
  );
}