import { NextResponse } from "next/server";
import { backendFetch } from "../../backend";

export async function GET() {
  const response = await backendFetch("/api/evals/report", { cache: "no-store" });
  const text = await response.text();
  return new NextResponse(text, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" }
  });
}
