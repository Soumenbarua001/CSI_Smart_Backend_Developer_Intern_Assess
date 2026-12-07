export function createRepositories(db) {
  const s = {
    listJunctions: db.prepare('SELECT * FROM junctions ORDER BY created_at'),
    getJunction: db.prepare('SELECT * FROM junctions WHERE id = ?'),
    insertJunction: db.prepare(`
      INSERT INTO junctions (id,name,config,mode,phase,active_axis,desired_state,actual_state,
        controller_status,phase_ends_at,manual_override,version,created_at,updated_at)
      VALUES (@id,@name,@config,@mode,@phase,@active_axis,@desired_state,@actual_state,
        @controller_status,@phase_ends_at,@manual_override,@version,@created_at,@updated_at)`),
    updateJunction: db.prepare(`
      UPDATE junctions SET mode=@mode, phase=@phase, active_axis=@active_axis,
        desired_state=@desired_state, actual_state=@actual_state,
        controller_status=@controller_status, phase_ends_at=@phase_ends_at,
        manual_override=@manual_override, version=@version, updated_at=@updated_at
      WHERE id=@id AND version=@prev_version`),

    waitingVehicles: db.prepare(
      "SELECT * FROM vehicles WHERE junction_id = ? AND status = 'WAITING' ORDER BY arrived_at"),
    insertVehicle: db.prepare(`
      INSERT INTO vehicles (junction_id,vehicle_id,vehicle_type,direction,sequence_no,status,arrived_at)
      VALUES (@junction_id,@vehicle_id,@vehicle_type,@direction,@sequence_no,'WAITING',@arrived_at)`),
    findWaitingByVehicleId: db.prepare(
      "SELECT * FROM vehicles WHERE junction_id=? AND vehicle_id=? AND status='WAITING' ORDER BY id LIMIT 1"),
    markCleared: db.prepare("UPDATE vehicles SET status='CLEARED', cleared_at=? WHERE id=?"),

    findEvent: db.prepare('SELECT * FROM events WHERE event_id = ?'),
    insertEvent: db.prepare(`
      INSERT INTO events (event_id,junction_id,vehicle_id,vehicle_type,direction,type,
        sequence_no,event_ts,received_at,outcome)
      VALUES (@event_id,@junction_id,@vehicle_id,@vehicle_type,@direction,@type,
        @sequence_no,@event_ts,@received_at,@outcome)`),
    lastSequence: db.prepare(
      'SELECT MAX(sequence_no) AS seq FROM events WHERE vehicle_id = ?'),

    appendAudit: db.prepare(`
      INSERT INTO audit_log (junction_id,ts,type,direction,mode,phase,message,data)
      VALUES (@junction_id,@ts,@type,@direction,@mode,@phase,@message,@data)`),

    insertCommand: db.prepare(`
      INSERT INTO controller_commands (id,junction_id,desired_state,status,issued_at,deadline_at)
      VALUES (@id,@junction_id,@desired_state,'PENDING',@issued_at,@deadline_at)`),
    getCommand: db.prepare('SELECT * FROM controller_commands WHERE id = ?'),
    resolveCommand: db.prepare(
      'UPDATE controller_commands SET status=?, resolved_at=? WHERE id=? AND status=\'PENDING\''),
    scheduleAck: db.prepare(
      "UPDATE controller_commands SET ack_at=? WHERE id=? AND status='PENDING'"),
    expiredCommands: db.prepare(
      "SELECT * FROM controller_commands WHERE junction_id=? AND status='PENDING' AND ack_at IS NULL AND deadline_at < ?"),
    dueAcks: db.prepare(
      "SELECT * FROM controller_commands WHERE junction_id=? AND status='PENDING' AND ack_at IS NOT NULL AND ack_at <= ?"),
    pendingForJunction: db.prepare(
      "SELECT * FROM controller_commands WHERE junction_id=? AND status='PENDING'"),
  };

  return {
    db,

    listJunctions: () => s.listJunctions.all(),
    getJunction: (id) => s.getJunction.get(id),

    insertJunction(row) { s.insertJunction.run(row); return s.getJunction.get(row.id); },

    saveJunction(state) {
      const row = {
        id: state.id,
        mode: state.mode,
        phase: state.phase,
        active_axis: state.activeAxis ?? null,
        desired_state: JSON.stringify(state.desired),
        actual_state: JSON.stringify(state.actual),
        controller_status: state.controllerStatus,
        phase_ends_at: state.phaseEndsAt ?? null,
        manual_override: state.manual ? JSON.stringify(state.manual) : null,
        version: state.version,
        prev_version: state.version - 1,
        updated_at: Date.now(),
      };
      const info = s.updateJunction.run(row);
      if (info.changes === 0) {
        throw new Error(`Optimistic lock failure on junction ${state.id}`);
      }
    },

    waitingVehicles: (id) => s.waitingVehicles.all(id),
    insertVehicle: (v) => s.insertVehicle.run(v),
    findWaitingByVehicleId: (j, v) => s.findWaitingByVehicleId.get(j, v),
    markCleared: (id, ts) => s.markCleared.run(ts, id),

    findEvent: (id) => s.findEvent.get(id),
    insertEvent: (e) => s.insertEvent.run(e),
    lastSequence: (vehicleId) => s.lastSequence.get(vehicleId)?.seq ?? null,

    appendAudit: (a) => s.appendAudit.run(a),
    queryAudit({ junctionId, type, direction, mode, limit = 100, before }) {
      const where = ['junction_id = @junctionId'];
      const params = { junctionId, limit };
      if (type) { where.push('type = @type'); params.type = type; }
      if (direction) { where.push('direction = @direction'); params.direction = direction; }
      if (mode) { where.push('mode = @mode'); params.mode = mode; }
      if (before) { where.push('id < @before'); params.before = before; }
      return db.prepare(
        `SELECT * FROM audit_log WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT @limit`
      ).all(params);
    },

    insertCommand: (c) => s.insertCommand.run(c),
    getCommand: (id) => s.getCommand.get(id),
    resolveCommand: (id, status, ts) => s.resolveCommand.run(status, ts, id),
    scheduleAck: (id, at) => s.scheduleAck.run(at, id),
    expiredCommands: (id, now) => s.expiredCommands.all(id, now),
    dueAcks: (id, now) => s.dueAcks.all(id, now),
    pendingForJunction: (id) => s.pendingForJunction.all(id),
  };
}