import { answerGuest, guestAnswer, noGuest } from "@/app/g/answers";
import { guestOf } from "@/app/g/guest";
import { GUEST_LIMITS, storeGuestImage } from "@/lib/boards";
import { readBody } from "@/lib/request-body";

export const dynamic = "force-dynamic";

const REFUSED = {
  view_only: 403,
  too_many_images: 409,
  images_not_accepted: 409,
  image_too_large: 413,
  unsupported_image: 415,
};

/** Takes the bytes of an image as they are, whatever type the request says. */
export const POST = (
  request: Request,
  { params }: { params: Promise<{ linkId: string }> },
): Promise<Response> =>
  answerGuest(async () => {
    const refuse = (error: keyof typeof REFUSED) =>
      guestAnswer(REFUSED[error], { error });
    // Nothing is read of what nobody may upload.
    const found = await guestOf(request, (await params).linkId);
    if (!found) return noGuest();
    if (!found.guest.canDraw) return refuse("view_only");
    const { imageBytes } = GUEST_LIMITS;
    const content =
      Number(request.headers.get("content-length")) > imageBytes
        ? null
        : await readBody(request, imageBytes);
    if (!content) return refuse("image_too_large");
    const result = await storeGuestImage(found.session, content);
    if (result.status === "ended") return noGuest();
    return result.status === "stored"
      ? guestAnswer(201, { fileId: result.fileId })
      : refuse(result.status);
  });
