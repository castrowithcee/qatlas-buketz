"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { AppPage } from "@/app/_ui/app-page";
import { Button, buttonClass } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { OlderButton } from "@/app/_ui/older-button";
import {
  changedHere,
  notificationsRead,
  useChangedHere,
  useUnreadCount,
} from "@/app/_ui/unread";
import { useOlder } from "@/app/_ui/use-older";
import {
  NOTIFICATION_SETTINGS_PATH,
  NOTIFICATIONS_PATH,
} from "@/lib/auth/routes";
import { markAllReadAction, olderNotificationsAction } from "./actions";
import type { NotificationItem } from "./data";
import { NotificationRow } from "./notification-row";

const weekday = new Intl.DateTimeFormat("de-DE", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const withYear = new Intl.DateTimeFormat("de-DE", {
  dateStyle: "long",
  timeZone: "UTC",
});

/** The heading over a day, `day` and `today` as YYYY-MM-DD. */
export function dayLabel(day: string, today: string): string {
  const date = new Date(day);
  const ago = (Date.parse(today) - date.getTime()) / 86_400_000;
  if (ago === 0) return "Heute";
  if (ago === 1) return "Gestern";
  return (day.slice(0, 4) === today.slice(0, 4) ? weekday : withYear).format(
    date,
  );
}

/** The newest day first, within a day in the order of the list. */
export function byDay<T extends { day: string }>(items: T[]) {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const day = days.get(item.day);
    if (day) day.push(item);
    else days.set(item.day, [item]);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a));
}

const SEGMENT =
  "min-h-target flex items-center gap-1.5 rounded-control px-3.5 text-sm text-muted aria-[current]:bg-surface aria-[current]:text-fg aria-[current]:outline-control aria-[current]:font-semibold aria-[current]:outline max-md:flex-1 max-md:justify-center max-md:min-h-11";

export function NotificationList({
  accountId,
  first,
  unreadOnly = false,
}: {
  accountId: string;
  first: { items: NotificationItem[]; next: string | null; today: string };
  unreadOnly?: boolean;
}) {
  const count = useUnreadCount(usePathname());
  useChangedHere();
  const list = useOlder(first, (after) =>
    olderNotificationsAction(after, unreadOnly),
  );
  const root = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);

  const unread = (item: NotificationItem) => {
    const changed = changedHere.get(item.id);
    return changed === undefined ? !item.read : changed === "unread";
  };
  const here = list.items.filter(
    (item) => changedHere.get(item.id) !== "removed",
  );
  const shown = unreadOnly ? here.filter(unread) : here;
  const anyUnread = count > 0 || here.some(unread);

  async function markAll() {
    setBusy(true);
    setSaid(null);
    const done = await markAllReadAction(here[0]!.id).catch(() => false);
    setBusy(false);
    if (!done) {
      return setSaid({
        tone: "error",
        text: "Das Markieren ist fehlgeschlagen. Lade die Seite neu und versuche es erneut.",
      });
    }
    notificationsRead(here.map(({ id }) => id));
  }

  const filter = (title: string, onlyUnread: boolean) => (
    <Link
      href={NOTIFICATIONS_PATH + (onlyUnread ? "?filter=ungelesen" : "")}
      aria-current={unreadOnly === onlyUnread ? "page" : undefined}
      className={SEGMENT}
    >
      {title}
      {onlyUnread && count > 0 && <span className="tabular-nums">{count}</span>}
    </Link>
  );

  return (
    <AppPage
      title="Hinweise"
      action={
        <span className="flex items-center gap-1">
          <Button
            look="quiet"
            icon="check"
            compact
            onClick={markAll}
            disabled={busy || !anyUnread || here.length === 0}
          >
            Alle gelesen
          </Button>
          <Link
            href={NOTIFICATION_SETTINGS_PATH}
            aria-label="Hinweise einstellen"
            data-tip="Hinweise einstellen"
            className={buttonClass("quiet", "square")}
          >
            <Icon name="settings" />
          </Link>
        </span>
      }
    >
      <div ref={root} className="flex flex-col gap-3">
        <nav
          aria-label="Auswahl"
          className="bg-raise rounded-box flex gap-0.5 self-start p-0.5 max-md:self-stretch"
        >
          {filter("Alle", false)}
          {filter("Ungelesen", true)}
        </nav>
        {said && <Notice tone={said.tone}>{said.text}</Notice>}
        {shown.length === 0 ? (
          <p className="text-muted text-sm">
            {unreadOnly
              ? "Alles gelesen. Neue Erwähnungen, Zuweisungen und Deadlines erscheinen hier."
              : "Noch keine Hinweise. Hier steht, wenn dich jemand erwähnt, dir eine Aufgabe zuweist oder sich an deinen Aufgaben etwas tut."}
          </p>
        ) : (
          <ol aria-label="Hinweise" className="flex flex-col gap-3">
            {byDay(shown).map(([day, items]) => (
              <li key={day}>
                <h2 id={`tag-${day}`} className="text-sm font-semibold">
                  {dayLabel(day, first.today)}
                </h2>
                <ul aria-labelledby={`tag-${day}`}>
                  {items.map((item) => (
                    <NotificationRow
                      key={item.id}
                      accountId={accountId}
                      item={item}
                      unread={unread(item)}
                      list={root}
                      tell={(tone, text) => setSaid({ tone, text })}
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
        <OlderButton list={list}>Ältere Hinweise laden</OlderButton>
      </div>
    </AppPage>
  );
}
