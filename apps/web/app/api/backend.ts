export const runtime = "nodejs";

export function backendUrl(path: string) {
  const base = process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
  return `${base.replace(/\/$/, "")}${path}`;
}
