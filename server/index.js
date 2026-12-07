import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { config } from './config.js';
import { openDatabase } from './db/index.js';
import { createRepositories } from './db/repositories.js';
import { bus } from './services/bus.js';
import { JunctionRegistry } from './domain/registry.js';
import { createApi } from './http/api.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const logger = console;

const db = openDatabase(config.dbPath);
const repo = createRepositories(db);
const registry = new JunctionRegistry({ repo, bus, logger });

await registry.boot();

const app = express();
app.use(express.json({ limit: '256kb' }));

app.use('/api', createApi({ registry, repo, bus }));

const distDir = path.resolve(here, '../client/dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Central error handler — all domain errors carry an HTTP status.
app.use((err, req, res, _next) => {
  const status = err.status ?? 500;
  if (status >= 500) logger.error(err);
  res.status(status).json({
    error: { message: err.message, status, code: err.code ?? 'ERROR' },
  });
});

app.listen(config.port, () => {
  logger.log(`⚙  Bay Interlock API on http://localhost:${config.port}`);
  logger.log(`   junctions: ${[...registry.engines.keys()].join(', ')}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    logger.log(`\n${signal} — closing database cleanly`);
    db.close();
    process.exit(0);
  });
}