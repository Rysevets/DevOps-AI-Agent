import { NextResponse } from "next/server";

export async function GET() {
  const response = await fetch("http://127.0.0.1:4000/api/evals/report", { cache: "no-store" });
  const text = await response.text();
  return new NextResponse(text, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" }
  });
}
