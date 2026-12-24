import { symbolImageHeaders } from "@/app/api/v1/symbol";
import { getSessionActor } from "@/lib/auth/access";
import { getSymbolImage } from "@/lib/symbols";

export const dynamic = "force-dynamic";

const refused = (error: string, status: number) =>
  Response.json(
    { error },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );

/**
 * The image of a symbol for the pages of the app. A browser keeps it: the content of an id never
 * changes, and the cookie keeps accounts apart that share a browser. src/proxy.ts leaves the
 * Cache-Control of this path alone.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ imageId: string }> },
): Promise<Response> {
  const actor = await getSessionActor(request.headers);
  if (!actor) return refused("unauthorized", 401);
  // The same without access and when there is none.
  const image = await getSymbolImage(actor, (await params).imageId);
  if (!image) return refused("not_found", 404);
  return new Response(new Uint8Array(image.content), {
    headers: {
      ...symbolImageHeaders(image.contentType),
      "Cache-Control": "private, max-age=31536000, immutable",
      Vary: "Cookie",
    },
  });
}
