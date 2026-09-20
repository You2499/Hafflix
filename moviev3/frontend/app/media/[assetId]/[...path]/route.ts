import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { NextResponse } from "next/server";

const contentTypes: Record<string, string> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
  ".vtt": "text/vtt; charset=utf-8",
};

function safePath(assetId: string, parts: string[]): string | null {
  const segments = [assetId, ...parts];
  if (
    segments.some(
      (part) => !part || part === "." || part === ".." || part.includes("/"),
    )
  ) {
    return null;
  }
  return resolve(process.cwd(), "public", "e2e-media", ...segments);
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ assetId: string; path: string[] }> },
): Promise<Response> {
  if (process.env.E2E_MEDIA_PROXY !== "true") {
    return new NextResponse("Not found", { status: 404 });
  }

  const { assetId, path } = await params;
  const filePath = safePath(assetId, path);
  const root = resolve(process.cwd(), "public", "e2e-media");
  if (!filePath || !filePath.startsWith(`${root}/`)) {
    return new NextResponse("Not found", { status: 404 });
  }

  try {
    const body = await readFile(/* turbopackIgnore: true */ filePath);
    return new NextResponse(Uint8Array.from(body), {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": contentTypes[extname(filePath).toLowerCase()] ?? "application/octet-stream",
      },
    });
  } catch {
    return new NextResponse("Not found", { status: 404 });
  }
}
