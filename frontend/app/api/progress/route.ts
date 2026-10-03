import { NextRequest, NextResponse } from "next/server";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const rawUrl =
      process.env.NEXT_PUBLIC_CONVEX_SITE_URL ||
      (process.env.NEXT_PUBLIC_CONVEX_URL
        ? process.env.NEXT_PUBLIC_CONVEX_URL.replace(".cloud", ".site").replace(/\/$/, "")
        : "https://sensible-lark-802.convex.site");

    const endpoint = `${rawUrl}/api/save-progress-beacon`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal Server Error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    },
  });
}
