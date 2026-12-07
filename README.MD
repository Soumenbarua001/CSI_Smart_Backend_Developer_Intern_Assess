# Factory Floor Traffic & Bay Interlock System

Event-driven junction interlock engine + Operator Console for an internal factory logistics
network. Junction-agnostic by design: nothing in the domain engine or UI hardcodes Junction A.

**Stack:** Node.js (ESM) · Express · SQLite (better-sqlite3, WAL) · React + Vite · SSE

```bash
npm install
npm run dev     # API :4000, console :5173
npm test        # domain & safety tests
npm run build && npm start   # single-process production