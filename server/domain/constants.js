export const MODES = Object.freeze({
  AUTOMATIC: 'AUTOMATIC', MANUAL: 'MANUAL', EMERGENCY: 'EMERGENCY', DEGRADED: 'DEGRADED',
});

export const PHASES = Object.freeze({ GREEN: 'GREEN', YELLOW: 'YELLOW', ALL_RED: 'ALL_RED' });

export const VEHICLE_TYPES = Object.freeze([
  'EMERGENCY', 'TRUCK', 'FORKLIFT', 'EMPLOYEE_VEHICLE',
]);

// Priority weight used by the scheduler. EMERGENCY dominates by design.
export const PRIORITY_WEIGHT = Object.freeze({
  EMERGENCY: 100, TRUCK: 20, FORKLIFT: 8, EMPLOYEE_VEHICLE: 3,
});

export const SCORING = Object.freeze({
  QUEUE_WEIGHT: 4,              // per waiting vehicle
  WAIT_WEIGHT: 1,               // per second of the oldest vehicle's wait
  STARVATION_THRESHOLD_S: 60,   // wait beyond this earns bonus
  STARVATION_BONUS_PER_MIN: 60, // per started minute past threshold
  EMERGENCY_BONUS: 50,          // flat bonus for an axis holding an emergency vehicle
  HYSTERESIS: 25,               // challenger must beat incumbent by this margin
});

export const CONTROLLER_STATUS = Object.freeze({
  ONLINE: 'ONLINE', OFFLINE: 'OFFLINE', NACKED: 'NACKED', DEGRADED: 'DEGRADED',
});