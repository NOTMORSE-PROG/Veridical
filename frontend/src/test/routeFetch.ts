// A fetch stub that answers by method and path, and records every request,
// for screens that write as well as read. A handler may be a body (200), a
// [status, body] pair, or a function of the parsed request.
import { vi } from "vitest";

export interface RecordedRequest {
  method: string;
  path: string;
  search: string;
  body: unknown;
}

type Answer = unknown | [number, unknown];
type Handler = Answer | ((request: RecordedRequest) => Answer);

export function routeFetch(routes: Record<string, Handler>) {
  const requests: RecordedRequest[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString(), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    const request = { method, path: url.pathname, search: url.search, body };
    requests.push(request);
    const handler = routes[`${method} ${url.pathname}`] ?? (method === "GET" ? routes[url.pathname] : undefined);
    if (handler === undefined) {
      return new Response(JSON.stringify({ error: { code: "internal", message: "no handler" } }), { status: 404 });
    }
    const answer = typeof handler === "function" ? (handler as (request: RecordedRequest) => Answer)(request) : handler;
    const [status, payload] = Array.isArray(answer) && answer.length === 2 && typeof answer[0] === "number"
      ? answer as [number, unknown] : [200, answer];
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(payload), { status });
  });
  return { fetcher, requests };
}

export function apiError(status: number, code: string, message: string, details: Record<string, unknown> = {}): [number, unknown] {
  return [status, { error: { code, message, details } }];
}
