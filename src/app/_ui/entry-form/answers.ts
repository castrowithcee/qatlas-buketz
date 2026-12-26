import type { ComponentType } from "react";
import type { EditLink, OwnEntry } from "@/lib/apps";

export type { EditLink, OwnEntry };

/** What a form learns when it is sent or looks for something to choose, whoever it is that sends it. */
export type SendAnswer =
  | { status: "sent"; editLink?: EditLink }
  /** A value does not fit its field. */
  | { status: "invalid"; fieldId: string }
  /** closed: nobody can send it now, and full: not until tomorrow. refused and gone: this account cannot. */
  | { status: "closed" | "full" | "refused" | "gone" | "too_large" }
  /** The proof does not count any more, and nothing was added with it. Another one helps. */
  | { status: "expired" }
  /** Nothing was done for now, but it can be after so many seconds. */
  | { status: "later"; seconds?: number };
export type SendRefused = Exclude<SendAnswer, { status: "sent" }>;

/** What a form without an account sends along with its values. */
export type FormProof = {
  /** That a browser has solved what it was asked. */
  proof: string;
  /** Of the input that no person sees. */
  trap: string;
};
/** Gets that proof. The form knows nothing of how that works. */
export type FormGuard = {
  /** The same one until it is dropped. It fails when there is no answer. */
  get: () => Promise<{ status: "ready"; proof: string } | SendRefused>;
  /** It was used up or does not count any more. */
  drop: () => void;
  /** Stands beside the button that sends, for what a person may have to do for the proof. */
  Room?: ComponentType;
};

/**
 * Changing again what was sent without an account, with the secret of the link that sending has given. It goes to the
 * server in the body of a request, and nowhere else.
 */
export type OwnEntries = {
  /** The proof is another one than that for a new entry. */
  guard: FormGuard;
  /** The address to keep. */
  addressOf: (secret: string) => string;
  /** It fails when there is no answer. gone: the secret opens nothing here, whatever the reason. */
  read: (
    secret: string,
  ) => Promise<
    | { status: "ok"; entry: OwnEntry }
    | { status: "gone" }
    | { status: "later"; seconds: number }
  >;
  /** With all values of the form. The same key with the same ones changes at most once. */
  change: (
    secret: string,
    change: { state: string; values: Record<string, unknown> },
    key: string,
    proof: FormProof,
  ) => Promise<ChangeAnswer>;
};
/** conflict: nothing was written, because somebody else has changed the entry since. It is as it is now. */
export type ChangeAnswer = SendAnswer | { status: "conflict"; entry: OwnEntry };

export type Choices = {
  data: { id: string; name: string | null }[];
  more: boolean;
};
