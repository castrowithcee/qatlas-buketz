"use client";

import { Actor } from "@/app/_ui/actor";
import type { CommentTarget } from "../comment-actions";
import { olderHistoryAction } from "../history-actions";
import type { HistoryItem } from "./history-data";
import { OlderButton } from "@/app/_ui/older-button";
import { Disclosure, sectionClass, sectionHeading } from "@/app/_ui/section";
import { useOlder } from "@/app/_ui/use-older";
import { TaskVersions } from "./task-versions";

export function HistoryList({
  target,
  first,
  canEdit,
}: {
  target: CommentTarget;
  canEdit: boolean;
  first: { items: HistoryItem[]; next: string | null };
}) {
  const list = useOlder(first, (after) => olderHistoryAction(target, after));
  return (
    <section className={sectionClass}>
      <Disclosure summary={<h3 className={sectionHeading}>Verlauf</h3>}>
        <ol className="flex flex-col gap-3 text-sm">
          {list.items.map((item) => (
            <li key={item.id} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-center gap-x-2">
                <Actor actor={item.actor} />
                <time dateTime={item.createdAt} className="text-muted">
                  {item.time}
                </time>
              </div>
              <p className="break-words">{item.text}</p>
              {item.version !== undefined && (
                <TaskVersions
                  target={target}
                  canEdit={canEdit}
                  version={item.version}
                />
              )}
            </li>
          ))}
        </ol>
        <OlderButton list={list}>Ältere Einträge laden</OlderButton>
      </Disclosure>
    </section>
  );
}
