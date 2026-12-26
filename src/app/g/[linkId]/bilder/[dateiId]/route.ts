import { fileContentResponse } from "@/app/api/v1/files/content-answer";
import { answerGuest, noGuest } from "@/app/g/answers";
import { getGuestImage } from "@/lib/boards";
import { readGuestSession } from "@/lib/boards/guest-cookie";

export const dynamic = "force-dynamic";

/**
 * An image that the board shows, once the virus scan has released it. The session alone says which
 * board that is, whatever link the address names: a board may show many, each asked for by itself.
 */
export const GET = (
  request: Request,
  { params }: { params: Promise<{ linkId: string; dateiId: string }> },
): Promise<Response> =>
  answerGuest(async () => {
    const { dateiId } = await params;
    const session = readGuestSession(request.headers);
    const image = session && (await getGuestImage(session, dateiId));
    if (!image) return noGuest();
    const { sha256, ...file } = image;
    return fileContentResponse(
      request,
      { ...file, name: "Bild" },
      `"${sha256}"`,
      true,
      dateiId,
    );
  });
