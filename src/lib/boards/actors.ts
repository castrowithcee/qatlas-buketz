import { entryActor, type EntryActor } from "@/lib/tasks/sql";

/** Who drew on a board. Unlike anywhere else that can be somebody without an account. */

export type GuestActor = {
  type: "guest";
  tokenName: null;
  account: null;
  /** What the guest called themselves. It proves nothing. */
  guestName: string;
};
export type BoardActor = EntryActor | GuestActor;

/** SQL for the guest with this name. */
export const guestSql = (name: string) =>
  `json_build_object('type', 'guest', 'tokenName', NULL, 'account', NULL, 'guestName', ${name})`;

/** SQL for the BoardActor of a row of board_version_actor. */
export const boardActorSql = (row: string) =>
  `CASE WHEN ${row}.guest_name IS NOT NULL THEN ${guestSql(`${row}.guest_name`)}
        ELSE ${entryActor(row, "account_id")} END`;
