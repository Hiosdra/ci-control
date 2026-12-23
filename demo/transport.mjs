import { sampleData } from "./data.mjs";

const { state, local, logs, perf } = sampleData();
export async function request(url, options = {}) {
  options.signal?.throwIfAborted();
  if (url === "/api/refresh") return Response.json(state);
  if (options.method && options.method !== "GET") return new Response(null, { status: 403 });
  if (url === "/api/perf") return Response.json(perf);
  if (url === "/api/local-runners") return Response.json(local);
  if (url.endsWith("/logs")) return Response.json({
    logs: url.includes("/280/") ? logs : "##[error]Index mismatch: expected 120 records, received 117",
  });
  return new Response(null, { status: 404 });
}

export function openStream() {
  const send = () => {
    state.updatedAt = new Date().toISOString();
    stream.onmessage?.({ data: JSON.stringify(state) });
  };
  const initial = setTimeout(send, 0);
  const timer = setInterval(send, state.pollIntervalMs);
  const stream = { close() { clearTimeout(initial); clearInterval(timer); } };
  return stream;
}
