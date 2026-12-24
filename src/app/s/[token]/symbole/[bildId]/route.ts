import { symbolImageHeaders } from "@/app/api/v1/symbol";
import { notPublic, publicContent } from "@/app/s/answers";
import { getPublicSymbol } from "@/lib/shares/public";

export const dynamic = "force-dynamic";

/** The image beside the name of a public page, for everybody with the link. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string; bildId: string }> },
): Promise<Response> {
  const { token, bildId } = await params;
  const image = await getPublicSymbol(token, bildId);
  if (!image) return notPublic();
  return publicContent(
    new Response(new Uint8Array(image.content), {
      headers: symbolImageHeaders(image.contentType),
    }),
    image.searchable,
  );
}
