import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { readAppSignInPicture } from "@/lib/apps";
import { readAppAddress } from "@/lib/apps/address-rules";

export const dynamic = "force-dynamic";

/** The picture behind the sign-in at the address, the same 404 for every address that has none to show. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ adresse: string }> },
): Promise<Response> {
  const address = readAppAddress((await params).adresse);
  const picture = address && (await readAppSignInPicture(address));
  if (!picture) return new Response(null, { status: 404 });
  return fileContentResponse(
    request,
    { ...picture, name: "anmeldebild" },
    `"${picture.sha256}"`,
    true,
  );
}
