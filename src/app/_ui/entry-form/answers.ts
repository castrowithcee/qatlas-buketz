/** What a form learns when it is sent or looks for something to choose, whoever it is that sends it. */
export type SendAnswer =
  | { status: "sent" }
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
};

export type Choices = {
  data: { id: string; name: string | null }[];
  more: boolean;
};
