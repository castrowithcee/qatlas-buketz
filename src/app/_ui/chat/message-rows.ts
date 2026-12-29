import { DEFAULT_TIME_ZONE } from "@/lib/accounts/time-zone-rules";
import type { ChatMessage } from "./api";
import type { OutgoingMessage } from "./outbox";

/** A message with what stands above it. */
export type MessageRow = {
  /** The id of the message, the same while it is sent and once it is there. */
  key: string;
  message: ChatMessage | null;
  /** In place of the message, while the channel does not have it. */
  outgoing: OutgoingMessage | null;
  /** The day, on its first message. */
  day: string | null;
  /** The line for what is new is above it. */
  isNew: boolean;
  /** Goes on right after a message of the same person, whose name stands there. */
  isFollowing: boolean;
};

const TOGETHER_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

const timeZone = DEFAULT_TIME_ZONE;
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone });
const time = new Intl.DateTimeFormat("de-DE", { timeStyle: "short", timeZone });
const date = { weekday: "long", day: "numeric", month: "long" } as const;
const thisYear = new Intl.DateTimeFormat("de-DE", { ...date, timeZone });
const anyYear = new Intl.DateTimeFormat("de-DE", {
  ...date,
  year: "numeric",
  timeZone,
});

export const timeOf = (at: string) => time.format(new Date(at));
export const dayOf = (at: Date) => dayKey.format(at);

/** `today` as of dayOf. */
function dayLabel(at: Date, today: string): string {
  const day = dayOf(at);
  if (day === today) return "Heute";
  const noon = Date.parse(`${today}T12:00:00Z`);
  if (day === new Date(noon - DAY_MS).toISOString().slice(0, 10)) {
    return "Gestern";
  }
  const isThisYear = day.slice(0, 4) === today.slice(0, 4);
  return (isThisYear ? thisYear : anyYear).format(at);
}

export function rowsOf(
  {
    messages,
    outgoing,
    newFrom,
  }: {
    messages: ChatMessage[];
    outgoing: OutgoingMessage[];
    newFrom: string | null;
  },
  accountId: string,
  today: string,
): MessageRow[] {
  let before: { author: string | null; at: number; day: string } | null = null;
  const row = (
    key: string,
    author: string | null,
    at: Date,
    content: Pick<MessageRow, "message" | "outgoing">,
  ): MessageRow => {
    const day = dayOf(at);
    const isNewDay = before?.day !== day;
    const isNew = key === newFrom;
    const isFollowing =
      !isNewDay &&
      !isNew &&
      author !== null &&
      before!.author === author &&
      at.getTime() - before!.at < TOGETHER_MS;
    before = { author, at: at.getTime(), day };
    return {
      ...content,
      key,
      day: isNewDay ? dayLabel(at, today) : null,
      isNew,
      isFollowing,
    };
  };
  return [
    ...messages.map((message) =>
      row(
        message.id,
        message.author.account?.id ?? null,
        new Date(message.createdAt),
        { message, outgoing: null },
      ),
    ),
    ...outgoing.map((one) =>
      row(one.id, accountId, new Date(one.at), {
        message: null,
        outgoing: one,
      }),
    ),
  ];
}
