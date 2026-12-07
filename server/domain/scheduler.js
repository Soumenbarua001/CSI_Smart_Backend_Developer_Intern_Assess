import { PRIORITY_WEIGHT, SCORING } from './constants.js';

/**
 * score(axis) =
 *    QUEUE_WEIGHT              * waitingCount
 *  + Σ PRIORITY_WEIGHT(type)   // EMERGENCY 100, TRUCK 20, FORKLIFT 8, EMPLOYEE 3
 *  + WAIT_WEIGHT              * oldestWaitSeconds
 *  + STARVATION_BONUS_PER_MIN * startedMinutesBeyond(60s)
 *  + EMERGENCY_BONUS           // flat, if an EMERGENCY is waiting on the axis
 */
export function scoreAxis(axisId, vehicles, now) {
  const count = vehicles.length;
  if (count === 0) {
    return { axisId, score: 0, count: 0, hasEmergency: false, parts: {} };
  }
  const prioritySum = vehicles.reduce(
    (sum, v) => sum + (PRIORITY_WEIGHT[v.vehicleType] ?? 0), 0);
  const oldestWaitS = Math.max(...vehicles.map((v) => (now - v.arrivedAt) / 1000));
  const overThreshold = Math.max(0, oldestWaitS - SCORING.STARVATION_THRESHOLD_S);
  const starvationBonus =
    Math.ceil(overThreshold / 60) * SCORING.STARVATION_BONUS_PER_MIN;
  const hasEmergency = vehicles.some((v) => v.vehicleType === 'EMERGENCY');

  const score =
    SCORING.QUEUE_WEIGHT * count +
    prioritySum +
    SCORING.WAIT_WEIGHT * oldestWaitS +
    starvationBonus +
    (hasEmergency ? SCORING.EMERGENCY_BONUS : 0);

  return {
    axisId, score, count, hasEmergency,
    parts: {
      queue: SCORING.QUEUE_WEIGHT * count,
      priority: prioritySum,
      wait: SCORING.WAIT_WEIGHT * oldestWaitS,
      starvation: starvationBonus,
      emergency: hasEmergency ? SCORING.EMERGENCY_BONUS : 0,
    },
  };
}

/**
 * Deterministic axis selection.
 * Priority order: EMERGENCY demand > raw score (with hysteresis vs incumbent).
 */
export function chooseAxis({ axes, vehiclesByAxis, now, currentAxis }) {
  const scores = axes.map((a) =>
    scoreAxis(a.id, vehiclesByAxis[a.id] ?? [], now));

  const withDemand = scores.filter((s) => s.count > 0);
  if (withDemand.length === 0) {
    return { axis: null, reason: 'NO_DEMAND', scores };
  }

  const emergencyAxis = withDemand
    .filter((s) => s.hasEmergency)
    .sort((a, b) => b.score - a.score)[0];
  if (emergencyAxis) {
    return { axis: emergencyAxis.axisId, reason: 'EMERGENCY_PRIORITY', scores };
  }

  const best = [...withDemand].sort((a, b) => b.score - a.score)[0];
  const incumbent = scores.find((s) => s.axisId === currentAxis);

  if (
    incumbent && incumbent.count > 0 &&
    best.axisId !== currentAxis &&
    best.score - incumbent.score < SCORING.HYSTERESIS
  ) {
    return { axis: currentAxis, reason: 'HYSTERESIS', scores };
  }

  return { axis: best.axisId, reason: 'SCORE', scores };
}