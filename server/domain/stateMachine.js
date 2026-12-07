import { PHASES } from './constants.js';

/** Direction -> axis id, using a junction's axis config. */
export function axisOfDirection(direction, axes) {
  const axis = axes.find((a) => a.directions.includes(direction));
  if (!axis) throw new Error(`Direction ${direction} is not mapped to any axis`);
  return axis.id;
}

/** All directions that belong to an axis. */
export function axisDirections(axisId, axes) {
  return axes.find((a) => a.id === axisId)?.directions ?? [];
}

/**
 * Safety invariant #1: two different axes are mutually exclusive green.
 * Same-axis (e.g. NORTH + SOUTH) sharing green is legal.
 */
export function areConflictingAxes(a, b) {
  return Boolean(a) && Boolean(b) && a !== b;
}

/**
 * Safety invariant #2: the only legal successor of GREEN is YELLOW,
 * of YELLOW is ALL_RED, of ALL_RED is GREEN. GREEN -> GREEN is forbidden.
 */
export function assertLegalTransition(from, to) {
  const legal = {
    [PHASES.GREEN]: [PHASES.YELLOW],
    [PHASES.YELLOW]: [PHASES.ALL_RED],
    [PHASES.ALL_RED]: [PHASES.GREEN],
  };
  if (!legal[from]?.includes(to)) {
    throw new Error(`Illegal phase transition ${from} -> ${to}`);
  }
}

/** Assert that a proposed (phase, axis) pair cannot produce conflicting greens. */
export function assertNoConflictingGreens(phase, axis, activeAxis) {
  if (phase !== PHASES.GREEN) return;
  if (areConflictingAxes(axis, activeAxis)) {
    throw new Error(`Conflicting green: ${axis} requested while ${activeAxis} is green`);
  }
}

export function phaseDurationMs(phase, cfg) {
  if (phase === PHASES.GREEN) return cfg.greenMs;
  if (phase === PHASES.YELLOW) return cfg.yellowMs;
  return cfg.allRedMs;
}