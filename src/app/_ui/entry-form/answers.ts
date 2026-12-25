/** What a form learns when it is sent or looks for something to choose, whoever it is that sends it. */
export type SendAnswer =
  | { status: "sent" }
  /** A value does not fit its field. */
  | { status: "invalid"; fieldId: string }
  /** closed: nobody can send it now. refused and gone: this account cannot. later: nothing was done for now. */
  | { status: "closed" | "refused" | "gone" | "later" };

export type Choices = {
  data: { id: string; name: string | null }[];
  more: boolean;
};
