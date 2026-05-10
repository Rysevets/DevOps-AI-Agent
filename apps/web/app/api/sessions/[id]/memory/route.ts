import { backendUrl } from "../../../backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: { id: string } }) {
  const url = new URL(request.url);
  const userId = url.searchParams.get("userId") ?? "00000000-0000-0000-0000-000000000001";
  const limit = url.searchParams.get("limit") ?? "20";
  const response = await fetch(
    backendUrl(`/api/sessions/${context.params.id}/memory?userId=${encodeURIComponent(userId)}&limit=${encodeURIComponent(limit)}`),
    { cache: "no-store" }
  );
  return new Response(await response.text(), {
    status: response.status,
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" }
  });
}
