"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type RefObject } from "react";
import { actorLabel, Avatar } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { Menu, type MenuItem } from "@/app/_ui/menu";
import { NextReviewSheet } from "@/app/_ui/next-review-sheet";
import { checkPageReviewAction } from "@/app/_ui/page-review-actions";
import { NO_REVIEW_ANSWER, reviewSaid } from "@/app/_ui/page-review-text";
import { ShortId } from "@/app/_ui/short-id";
import { RowSwipe } from "@/app/_ui/swipe-row";
import { InlineSign, Named } from "@/app/_ui/symbol";
import { offerUndo } from "@/app/_ui/undo";
import { isInspectionPath } from "@/lib/auth/routes";
import { notificationsChanged, notificationsRead } from "@/app/_ui/unread";
import { useWatch, withWatch, type Tell } from "@/app/_ui/watch";
import {
  markReadAction,
  markUnreadAction,
  removeAction,
  restoreNotificationAction,
} from "./actions";
import { muteAlertAction } from "@/app/(app)/workspaces/[id]/protokoll/alert-actions";
import {
  MUTE_LABEL,
  MUTED,
} from "@/app/(app)/workspaces/[id]/protokoll/alert-text";
import type { NotificationItem } from "./data";

const FAILED = "Das hat nicht geklappt. Versuche es noch einmal.";
const KEPT =
  "Der Hinweis bleibt gelesen: Dazu gibt es einen neueren ungelesenen.";

// Outside of the row, as "Rückgängig" may be used when it is gone.
async function markUnread(id: string, unread: boolean) {
  if (unread) {
    const done = await markUnreadAction(id);
    if (done === null) return { ok: false, message: FAILED };
    if (!done) return { ok: true, message: KEPT };
  } else if (!(await markReadAction(id))) {
    return { ok: false, message: FAILED };
  }
  notificationsChanged([id], unread ? "unread" : "read");
  const message = unread ? "Als ungelesen markiert" : "Als gelesen markiert";
  return { ok: true, message };
}

async function restore(id: string, unread: boolean) {
  const done = await restoreNotificationAction(id, unread);
  if (done === null) return { ok: false, message: FAILED };
  notificationsChanged([id], unread && done ? "unread" : "read");
  return { ok: true, message: "Der Hinweis ist wieder da." };
}

export function NotificationRow({
  item,
  unread,
  list,
  tell,
  accountId,
}: {
  accountId: string;
  item: NotificationItem;
  unread: boolean;
  /** Around all rows, for the focus when one goes. */
  list: RefObject<HTMLElement | null>;
  tell: Tell;
}) {
  const router = useRouter();
  const watch = useWatch(item.watch, tell);
  const link = `hinweis-${item.id}`;
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [sheetError, setSheetError] = useState<string>();

  /** Returns why it did not work. */
  async function check(dueOn?: string | null) {
    const { pageId, dueOn: told } = item.review!;
    setChecking(true);
    const answer = await checkPageReviewAction({
      pageId,
      base: { dueOn: told },
      dueOn,
    }).catch(() => NO_REVIEW_ANSWER);
    setChecking(false);
    if (answer.status === "refused") return answer.message;
    setChecked(true);
    setAsking(false);
    notificationsRead([item.id]);
    // The button goes away.
    document.getElementById(link)?.focus({ preventScroll: true });
    offerUndo({ text: reviewSaid(answer.review, accountId) });
  }

  function open() {
    if (!item.readOnOpen || !unread) return;
    void markReadAction(item.id).then(
      (read) => read && notificationsRead([item.id]),
      () => {},
    );
  }

  async function toggle() {
    const next = !unread;
    const done = await markUnread(item.id, next).catch(() => null);
    if (!done?.ok) return tell("error", done?.message ?? FAILED);
    if (done.message === KEPT) return tell("info", KEPT);
    offerUndo({
      text: done.message,
      undo: () => markUnread(item.id, !next),
    });
  }

  async function remove() {
    const was = unread;
    if (!(await removeAction(item.id).catch(() => false))) {
      return tell("error", FAILED);
    }
    // To the row beside it, before this one goes.
    const links = [
      ...(list.current?.querySelectorAll<HTMLElement>("[data-note-link]") ??
        []),
    ];
    const at = links.findIndex((other) => other.id === link);
    const row = links[at]?.closest("li");
    if (row?.contains(document.activeElement)) {
      (links[at + 1] ?? links[at - 1])?.focus();
    }
    notificationsChanged([item.id], "removed");
    offerUndo({
      text: "Hinweis entfernt",
      undo: () => restore(item.id, was),
    });
  }

  const [muted, setMuted] = useState(false);
  async function mute({
    workspaceId,
    alertId,
  }: {
    workspaceId: string;
    alertId: string;
  }) {
    const done = await muteAlertAction(workspaceId, alertId).catch(() => false);
    if (!done) return tell("error", FAILED);
    setMuted(true);
    tell("info", MUTED);
  }

  const read = unread ? "Als gelesen markieren" : "Als ungelesen markieren";
  const items: MenuItem[] = [
    { id: "open", label: "Öffnen", icon: "forward" },
    { id: "read", label: read, icon: "check" },
    ...(item.mute && !muted
      ? [{ id: "mute", label: MUTE_LABEL, icon: "bellOff" as const }]
      : []),
    {
      id: "remove",
      label: "Entfernen",
      icon: "trash",
      separated: true,
      danger: true,
    },
  ];
  function select(id: string) {
    if (watch.select(id)) return;
    if (id === "read") void toggle();
    else if (id === "remove") void remove();
    else if (id === "mute") void mute(item.mute!);
    else {
      open();
      router.push(item.href);
    }
  }

  return (
    <li className="group border-rule hover:bg-raise relative grid grid-cols-[1.625rem_minmax(0,1fr)_auto] content-start items-start gap-x-3 gap-y-1 border-t px-1 py-3 md:grid-cols-[1.625rem_minmax(0,1fr)_auto_auto_auto]">
      <span aria-hidden="true" className="flex justify-center">
        {item.massAction ? (
          <Icon name="warning" className="text-notice size-4" />
        ) : item.actor ? (
          <Avatar
            name={item.actor.account?.name ?? "?"}
            id={item.actor.account?.id}
            agent={item.actor.type === "agent"}
          />
        ) : (
          <Icon
            name={item.deadline ? "calendar" : "bell"}
            className="text-muted size-4"
          />
        )}
      </span>
      <div className="min-w-0 text-sm break-words">
        <p className={unread ? "font-semibold" : "text-muted"}>
          {/* The link covers the row. */}
          <Link
            id={link}
            data-note-link
            href={item.href}
            prefetch={isInspectionPath(item.href) ? false : undefined}
            onClick={open}
            className="after:absolute after:inset-0"
          >
            {item.actor && <b>{actorLabel(item.actor)} </b>}
            {item.page && <InlineSign kind="page" {...item.page} />}
            {!item.page && !item.project && item.projectId && (
              <InlineSign kind="project" id={item.projectId} />
            )}
            <ShortId id={item.taskShortId} />
            {item.text}
            {unread && <span className="sr-only">, ungelesen</span>}
          </Link>
        </p>
        {item.project && item.projectId && (
          <p className="text-muted">
            <Named kind="project" id={item.projectId} name={item.project} />
          </p>
        )}
        {item.review && !checked && (
          <p className="relative z-1 mt-1">
            <Button
              icon="shieldCheck"
              aria-busy={checking}
              className="max-md:min-h-[44px]"
              onClick={() => {
                if (checking) return;
                if (item.review!.days === null) return setAsking(true);
                void check().then((message) => {
                  if (message) tell("error", message);
                });
              }}
            >
              Jetzt geprüft
            </Button>
          </p>
        )}
        {asking && (
          <NextReviewSheet
            title="Jetzt geprüft"
            allowNever
            error={sheetError}
            onSend={async (dueOn) => setSheetError(await check(dueOn))}
            onClose={() => {
              setAsking(false);
              setSheetError(undefined);
            }}
          />
        )}
        {item.parts.length > 0 && (
          <details className="group/parts relative z-1">
            <summary className="text-muted min-h-target flex w-fit cursor-pointer items-center gap-1">
              <Icon
                name="chevron"
                className="size-3 -rotate-90 group-open/parts:rotate-0"
              />
              Einzeln zeigen
            </summary>
            <ul className="text-muted flex flex-col gap-1 pl-4">
              {item.parts.map((part) => (
                <li key={`${part.shortId} ${part.text}`}>
                  <ShortId id={part.shortId} />
                  {part.text}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      {item.clock && (
        <time
          dateTime={item.dateTime}
          className="text-muted col-start-2 row-start-2 text-[0.8125rem] whitespace-nowrap md:col-start-3 md:row-start-1"
        >
          {item.clock}
        </time>
      )}
      <button
        type="button"
        aria-label={read}
        data-tip={read}
        onClick={() => void toggle()}
        className="hover:bg-active rounded-control relative z-1 col-start-3 row-start-2 flex size-7 items-center justify-center justify-self-end md:col-start-4 md:row-start-1 pointer-coarse:size-11"
      >
        <span
          aria-hidden="true"
          className={`size-2.5 rounded-full ${unread ? "bg-accent" : "border-control border-[1.5px]"}`}
        />
      </button>
      <span className="relative z-1 col-start-3 row-start-1 flex justify-self-end md:col-start-5 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:has-aria-expanded:opacity-100 pointer-coarse:opacity-100">
        <RowSwipe
          right={{
            icon: "check",
            label: unread ? "Gelesen" : "Ungelesen",
            run: () => void toggle(),
          }}
        >
          <Menu
            label={`Aktionen für ${item.text}`}
            look="quiet"
            items={withWatch(items, watch.items)}
            onSelect={select}
            onToggle={watch.load}
          />
        </RowSwipe>
      </span>
    </li>
  );
}
