const BASE = import.meta.env.VITE_API_BASE || '/api';

async function request(path, options = {}) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = new Error(data?.error?.message ?? `Request failed (${res.status})`);
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  return data;
}

export const api = {
  listJunctions: () => request('/junctions'),
  getJunction: (id) => request(`/junctions/${id}`),
  createJunction: (body) =>
    request('/junctions', { method: 'POST', body: JSON.stringify(body) }),
  telemetry: (body) =>
    request('/telemetry/events', { method: 'POST', body: JSON.stringify(body) }),
  command: (id, body) =>
    request(`/junctions/${id}/commands`, { method: 'POST', body: JSON.stringify(body) }),
  ack: (body) =>
    request('/controller/ack', { method: 'POST', body: JSON.stringify(body) }),
  history: (id, params = {}) => {
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== '' && v !== null)
    );
    return request(`/junctions/${id}/history?${qs}`);
  },
};