"use client";

import Link from "next/link";
import { Icon } from "../icons";
import { OlderButton } from "../older-button";
import { sectionClass, sectionHeading } from "../section";
import { useOlder } from "../use-older";
import { loadChatBacklinksAction } from "./backlink-actions";
import type { ChatBacklinkRows } from "./backlink-rows";

/** Each leads to its place in the channel or thread. Nothing where there are none. */
export function BacklinkList({
  workspaceId,
  kind,
  id,
  first,
}: {
  workspaceId: string;
  kind: "task" | "page";
  id: string;
  first: ChatBacklinkRows;
}) {
  const list = useOlder(first, (after) =>
    loadChatBacklinksAction(workspaceId, kind, id, after),
  );
  if (list.items.length === 0) return null;
  return (
    <section className={sectionClass} data-chat-links={kind}>
      <h3 className={sectionHeading}>Verknüpfungen im Chat</h3>
      <ul className="flex flex-col">
        {list.items.map(({ id, href, channel, person, at, moment, text }) => (
          <li key={id}>
            <Link
              href={href}
              prefetch={false}
              className="hover:bg-hover rounded-control -mx-2 flex min-w-0 flex-col gap-0.5 px-2 py-1.5"
            >
              <span className="text-muted flex min-w-0 flex-wrap items-center gap-x-1.5 text-[0.8125rem]">
                <Icon
                  name={channel.isPrivate ? "lock" : "hash"}
                  className="size-3.5"
                />
                <span className="min-w-0 wrap-anywhere">{channel.name}</span>
                <span aria-hidden="true">·</span>
                <span className="min-w-0 wrap-anywhere">{person}</span>
                <span aria-hidden="true">·</span>
                <time dateTime={at} className="tabular-nums">
                  {moment}
                </time>
              </span>
              <span className="line-clamp-2 wrap-anywhere">{text}</span>
            </Link>
          </li>
        ))}
      </ul>
      <OlderButton list={list}>Weitere anzeigen</OlderButton>
    </section>
  );
}
