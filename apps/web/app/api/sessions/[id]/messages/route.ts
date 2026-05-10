import { backendUrl } from "../../../backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: { id: string } }) {
  const url = new URL(request.url);
  const limit = url.searchParams.get("limit") ?? "100";
  const response = await fetch(backendUrl(`/api/sessions/${context.params.id}/messages?limit=${encodeURIComponent(limit)}`), { cache: "no-store" });
  return new Response(await response.text(), {
    status: response.status,
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" }
  });
}
