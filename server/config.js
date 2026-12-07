export const config = {
  port: Number(process.env.PORT || 4000),
  dbPath: process.env.DB_PATH || './data/interlock.db',
  tickMs: Number(process.env.TICK_MS || 250),
  defaults: {
    greenMs: 15000,
    yellowMs: 5000,
    allRedMs: 2000,
    ackTimeoutMs: 3000,
    manualOverrideMs: 120000,
  },
  seedJunction: {
    id: 'junction-a',
    name: 'Junction A',
    axes: [
      { id: 'NS', directions: ['NORTH', 'SOUTH'] },
      { id: 'EW', directions: ['EAST', 'WEST'] },
    ],
  },
};