import type { FileEntry } from "@/lib/files/entries";
import type { ShownActor } from "../actor";
import { lastChangeDay } from "../last-change";

type Added = Pick<
  FileEntry,
  "addedOn" | "addedAt" | "addedBy" | "addedByToken" | "addedByGuest"
>;

/** The name of a token is not told. */
export const uploaderOf = (
  account: ShownActor["account"],
  tokenId: string | null,
  guestName: string | null,
): ShownActor =>
  guestName === null
    ? {
        type: tokenId === null ? "account" : "agent",
        tokenName: null,
        account,
      }
    : { type: "guest", tokenName: null, guestName };

/** Null without the right to know who worked when. */
export const adderOf = ({
  addedAt,
  addedBy,
  addedByToken,
  addedByGuest,
}: Added): ShownActor | null =>
  addedAt === null ? null : uploaderOf(addedBy, addedByToken, addedByGuest);

export const addedDay = ({ addedOn, addedAt }: Added) =>
  lastChangeDay({ on: addedOn, at: addedAt, by: null });
