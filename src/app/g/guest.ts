import {
  getGuest,
  readGuestBoardFrame,
  type GuestAccess,
  type GuestBoard,
} from "@/lib/boards";
import { readGuestSession } from "@/lib/boards/guest-cookie";

/** What the browser of a guest gets to know. */
export type GuestState = {
  /** As the app has cleaned it. */
  name: string;
  /** Follows the link and is told on the connection as well. */
  canDraw: boolean;
  board: { id: string } & Pick<GuestBoard, "name" | "look">;
};

/** Who asks, null without a session of this link that still opens it. */
export async function guestOf(
  request: Request,
  linkId: string,
): Promise<{ session: string; guest: GuestAccess } | null> {
  const session = readGuestSession(request.headers);
  const guest = session && (await getGuest(session));
  return guest && guest.linkId === linkId.toLowerCase()
    ? { session, guest }
    : null;
}

export async function guestState(
  session: string,
  { name, boardId }: GuestAccess,
): Promise<GuestState | null> {
  const frame = await readGuestBoardFrame(session);
  if (!frame) return null;
  const { canDraw, name: boardName, look } = frame;
  return { name, canDraw, board: { id: boardId, name: boardName, look } };
}
