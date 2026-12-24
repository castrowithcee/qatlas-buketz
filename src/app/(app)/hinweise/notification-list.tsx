"use client";

import Link from "next/link";
import { useState } from "react";
import { Actor } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { OlderButton } from "@/app/_ui/older-button";
import { Sign } from "@/app/_ui/symbol";
import { notificationsRead, readHere } from "@/app/_ui/unread";
import { useOlder } from "@/app/_ui/use-older";
import {
  markAllReadAction,
  markReadAction,
  olderNotificationsAction,
} from "./actions";
import type { NotificationItem } from "./data";

export function NotificationList({
  first,
}: {
  first: { items: NotificationItem[]; next: string | null };
}) {
  const list = useOlder(first, olderNotificationsAction);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const unread = (item: NotificationItem) =>
    !item.read && !readHere.has(item.id);

  if (list.items.length === 0) {
    return (
      <p className="text-muted text-sm">
        Noch keine Hinweise. Hier steht, wenn dich jemand erwähnt, dir eine
        Aufgabe zuweist oder sich an deinen Aufgaben etwas tut.
      </p>
    );
  }

  async function markAll() {
    setBusy(true);
    setFailed(false);
    const done = await markAllReadAction(list.items[0]!.id).catch(() => false);
    setBusy(false);
    if (!done) return setFailed(true);
    notificationsRead(list.items.map(({ id }) => id));
  }

  function open(item: NotificationItem) {
    if (!item.readOnOpen || !unread(item)) return;
    void markReadAction(item.id).then(
      (read) => read && notificationsRead([item.id]),
      () => {},
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {/* Older ones that are not loaded may be unread as well. */}
      {(list.more || list.items.some(unread)) && (
        <Button onClick={markAll} disabled={busy} className="self-start">
          Alle als gelesen markieren
        </Button>
      )}
      {failed && (
        <Notice tone="error">
          Das Markieren ist fehlgeschlagen. Lade die Seite neu und versuche es
          erneut.
        </Notice>
      )}
      <ol aria-label="Hinweise" className="flex flex-col gap-2">
        {list.items.map((item) => (
          <li key={item.id}>
            <Link
              href={item.href}
              onClick={() => open(item)}
              className={`rounded-box hover:bg-active flex flex-col gap-1 border p-3 text-sm ${unread(item) ? "border-control border-l-accent border-l-4" : "border-line"}`}
            >
              {item.actor && <Actor actor={item.actor} />}
              <span className="flex min-w-0 items-start gap-1.5">
                {item.about && (
                  <span className="flex h-lh items-center">
                    <Sign {...item.about} />
                  </span>
                )}
                <span className="min-w-0 break-words">{item.text}</span>
              </span>
              <span className="flex flex-wrap gap-x-2">
                <time dateTime={item.dateTime} className="text-muted">
                  {item.time}
                </time>
                {unread(item) && (
                  <span className="font-semibold">Ungelesen</span>
                )}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <OlderButton list={list}>Ältere Hinweise laden</OlderButton>
    </div>
  );
}
