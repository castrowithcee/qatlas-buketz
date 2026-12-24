import type { FileEntry } from "@/lib/files/entries";
import type { ShownActor } from "../actor";
import { lastChangeDay } from "../last-change";

type Added = Pick<
  FileEntry,
  "addedOn" | "addedAt" | "addedBy" | "addedByToken"
>;

/** Null without the right to know who worked when. The name of a token is not told. */
export const adderOf = ({
  addedAt,
  addedBy,
  addedByToken,
}: Added): ShownActor | null =>
  addedAt === null
    ? null
    : {
        type: addedByToken === null ? "account" : "agent",
        tokenName: null,
        account: addedBy,
      };

export const addedDay = ({ addedOn, addedAt }: Added) =>
  lastChangeDay({ on: addedOn, at: addedAt, by: null });
