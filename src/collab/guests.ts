import { checkLiveGuests, getGuest } from "@/lib/boards";
import { readGuestSession } from "@/lib/boards/guest-cookie";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import type { LiveAccess } from "@/lib/pages";
import { COLLAB_CLOSE, type CollabClose } from "@/lib/pages/collab-protocol";
import { clientIp, NO_TRUSTED_IP } from "@/lib/rate-limit";
import type { BoardAddress } from "./documents";

/** Somebody without an account on the board of a link, see src/lib/boards/guest.ts. */
export type Guest = {
  /** The same for all connections of a session. */
  id: string;
  /** A secret: it must not get into a log or to anybody else. */
  session: string;
  name: string;
  linkId: string;
  boardId: string;
  workspaceId: string;
  /** Of the connection. */
  ip: string;
};

/** What a guest may do now. `endsAt` is when that is over by itself, which nobody tells. */
export type GuestLiveAccess = LiveAccess & { endsAt: number };

/** Only the cookie of the guest counts, and only for the board and the link of the address. */
export async function admitGuest(
  headers: Headers,
  address: BoardAddress,
): Promise<{ guest: Guest; canEdit: boolean } | CollabClose> {
  const session = readGuestSession(headers);
  const found = session && (await getGuest(session));
  if (
    !found ||
    found.boardId !== address.id ||
    found.linkId !== address.guestLink
  ) {
    return COLLAB_CLOSE.guestEnded;
  }
  const { id, name, linkId, boardId, workspaceId, canDraw } = found;
  const ip = clientIp(headers);
  return {
    guest: { id, session, name, linkId, boardId, workspaceId, ip },
    canEdit: canDraw,
  };
}

/** As checkLiveBoards, in the order asked. A link never leads to another board. */
export async function checkGuests(
  sessions: string[],
): Promise<(LiveAccess | GuestLiveAccess)[]> {
  const found = await checkLiveGuests(sessions);
  return found.map((guest) => {
    const access = {
      isSignedIn: true,
      workspaceId: guest?.workspaceId ?? null,
      canView: guest !== null,
      canEdit: guest?.canDraw ?? false,
      canSeeHistory: false,
    };
    return guest ? { ...access, endsAt: Date.parse(guest.expiresAt) } : access;
  });
}

/** Whether one more connection of a guest is too many, beside those of the guests who are there. */
export function isFullFor(next: Guest, present: Guest[]): boolean {
  const count = (test: (guest: Guest) => boolean) =>
    present.filter(test).length;
  const ofLink = new Set(
    present.filter((it) => it.linkId === next.linkId).map((it) => it.session),
  );
  return (
    present.length >= GUEST_LIMITS.connections ||
    // A second tab is no other guest.
    ofLink.add(next.session).size > GUEST_LIMITS.guestsAtOnce ||
    count((it) => it.session === next.session) >=
      GUEST_LIMITS.sessionConnections ||
    count((it) => it.boardId === next.boardId) >=
      GUEST_LIMITS.boardConnections ||
    (next.ip !== NO_TRUSTED_IP &&
      count((it) => it.ip === next.ip) >= GUEST_LIMITS.addressConnections)
  );
}
