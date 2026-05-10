export const runtime = "nodejs";

export function backendUrl(path: string) {
  const base = process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
  return `${base.replace(/\/$/, "")}${path}`;
}

export function backendHeaders(headers?: HeadersInit) {
  const next = new Headers(headers);
  if (process.env.LOCAL_AUTH_TOKEN) next.set("x-local-auth-token", process.env.LOCAL_AUTH_TOKEN);
  return next;
}

export function backendFetch(path: string, init: RequestInit = {}) {
  return fetch(backendUrl(path), {
    ...init,
    headers: backendHeaders(init.headers)
  });
}
