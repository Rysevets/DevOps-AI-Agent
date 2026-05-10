import { backendFetch } from "../../backend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(request: Request) {
  const response = await backendFetch("/api/server-secrets/sudo-password", {
    method: "PUT",
    headers: { "Content-Type": request.headers.get("Content-Type") ?? "application/json" },
    body: await request.text(),
    cache: "no-store"
  });
  return new Response(await response.text(), {
    status: response.status,
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" }
  });
}

export async function DELETE(request: Request) {
  const response = await backendFetch("/api/server-secrets/sudo-password", {
    method: "DELETE",
    headers: { "Content-Type": request.headers.get("Content-Type") ?? "application/json" },
    body: await request.text(),
    cache: "no-store"
  });
  return new Response(await response.text(), {
    status: response.status,
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" }
  });
}
