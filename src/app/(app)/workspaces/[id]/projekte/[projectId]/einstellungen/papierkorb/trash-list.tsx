"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Actor } from "@/app/_ui/actor";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { OlderButton } from "@/app/_ui/older-button";
import { ShortId } from "@/app/_ui/short-id";
import { useOlder } from "@/app/_ui/use-older";
import type { TrashPage } from "./trash-data";

/** What restoring from the list came to. */
export type TrashAnswer = {
  id: string;
  /** What left the trash since the list was opened, to take it off. */
  gone: string[];
} & (
  | { status: "restored"; title: string }
  /** publicly: it becomes public, which the next try confirms. */
  | { status: "refused"; message: string; publicly?: true }
);

/** What was deleted of one kind of object, the last first, each with the way back. */
export function TrashList({
  first,
  older,
  answer,
  restore,
  busy,
  words,
  hrefOf,
  fields,
}: {
  first: TrashPage;
  older: (after: string) => Promise<TrashPage | null>;
  answer: TrashAnswer | null;
  restore: (form: FormData) => void;
  busy: boolean;
  words: {
    list: string;
    none: string;
    older: string;
    open?: string;
    /** What took it along when it is not in the list. */
    above?: string;
  };
  /** Where it opens once it is back, for a kind that has a page. */
  hrefOf?: (id: string) => string;
  /** What the form sends beside the version. */
  fields: (id: string) => ReactNode;
}) {
  const list = useOlder(first, older);
  const gone = answer?.gone ?? [];
  // What was deleted together also comes back together.
  const items = list.items.filter(
    ({ id, deletedWith }) =>
      !gone.includes(id) && !(deletedWith && gone.includes(deletedWith)),
  );
  return (
    <>
      {answer?.status === "refused" && (
        <Notice tone="error">{answer.message}</Notice>
      )}
      {answer?.status === "restored" && (
        <Notice>
          „{answer.title}“ ist wiederhergestellt.{" "}
          {hrefOf && (
            <Link
              prefetch={false}
              href={hrefOf(answer.id)}
              className="underline"
            >
              {words.open}
            </Link>
          )}
        </Notice>
      )}
      {items.length === 0 && !list.more ? (
        <p className="text-muted text-sm">{words.none}</p>
      ) : (
        <ul
          aria-label={words.list}
          className="divide-line border-line rounded-box divide-y border"
        >
          {items.map((item) => {
            const root = list.items.find(({ id }) => id === item.deletedWith);
            return (
              <li key={item.id} className="flex flex-col gap-2 p-3 text-sm">
                <span className="font-semibold wrap-anywhere">
                  <ShortId copy id={item.shortId} className="me-1.5" />
                  {item.title}
                </span>
                {item.deletedWith && (
                  <span className="wrap-anywhere">
                    Zusammen mit {root ? `„${root.title}“` : words.above}{" "}
                    gelöscht
                  </span>
                )}
                <span className="text-muted">
                  {item.deletedBy ? (
                    <Actor
                      actor={item.deletedBy}
                      prefix="Gelöscht von "
                      suffix={` am ${item.deletedAt}`}
                    />
                  ) : (
                    `Gelöscht am ${item.deletedAt}`
                  )}
                </span>
                <span className="text-muted">
                  {item.until
                    ? `Wiederherstellbar bis ${item.until}`
                    : "Unbegrenzt wiederherstellbar"}
                </span>
                <form
                  action={restore}
                  data-control={`restore-${item.id}`}
                  className="self-start"
                >
                  {fields(item.id)}
                  <input type="hidden" name="version" value={item.version} />
                  {answer?.status === "refused" &&
                    answer.publicly &&
                    answer.id === item.id && (
                      <input type="hidden" name="seenPublic" value="1" />
                    )}
                  <SubmitButton busy={busy}>
                    Wiederherstellen
                    <span className="sr-only">: {item.title}</span>
                  </SubmitButton>
                </form>
              </li>
            );
          })}
        </ul>
      )}
      <OlderButton list={list}>{words.older}</OlderButton>
    </>
  );
}
