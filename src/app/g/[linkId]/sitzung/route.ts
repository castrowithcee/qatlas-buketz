import { answerGuest, guestAnswer, noGuest } from "@/app/g/answers";
import { guestOf, guestState } from "@/app/g/guest";
import { guestCookies } from "@/lib/boards/guest-cookie";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ linkId: string }> };

/** Who the browser is on this link and what stands around the board. */
export const GET = (request: Request, { params }: Context): Promise<Response> =>
  answerGuest(async () => {
    const found = await guestOf(request, (await params).linkId);
    const state = found && (await guestState(found.session, found.guest));
    return state ? guestAnswer(200, state) : noGuest();
  });

/** Leaves the board: the browser forgets the session, which nobody else has. */
export const DELETE = (
  request: Request,
  { params }: Context,
): Promise<Response> =>
  answerGuest(async () => {
    const { linkId } = await params;
    const found = await guestOf(request, linkId);
    const response = new Response(null, { status: 204 });
    if (found) {
      for (const cookie of guestCookies(linkId, found.guest, null)) {
        response.headers.append("Set-Cookie", cookie);
      }
    }
    return response;
  });
