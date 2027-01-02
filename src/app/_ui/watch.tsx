"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import type { WatchedKind, WatchState } from "@/lib/notifications/rules";
import type { MenuItem } from "./menu";
import { getWatchAction, setWatchAction } from "./watch-actions";

export type WatchTarget = { kind: WatchedKind; id: string };
export type Said = { tone: "info" | "error"; text: string };
export type Tell = (tone: Said["tone"], text: string) => void;

const GERMAN = {
  watch: "Beobachten",
  unwatch: "Nicht mehr beobachten",
  mute: "Stummschalten",
  unmute: "Stummschaltung aufheben",
  watching: "Du bekommst Hinweise zu Änderungen",
  muted: "Nur noch Erwähnungen und Zuweisungen melden sich",
  unwatched: "Du beobachtest das nicht mehr",
  unmuted: "Stummschaltung aufgehoben",
  failed: "Das hat nicht geklappt. Versuche es noch einmal.",
};
/** What a menu and its answers say about watching. */
export type WatchTexts = typeof GERMAN;

/**
 * "Beobachten" and "Stummschalten" for a menu. The state is asked for when the menu opens (`load`),
 * not with each row of a list. Until it is there, an entry does what it says.
 */
export function useWatch(
  target: WatchTarget | null,
  tell: Tell,
  /** German for a page whose texts are not moved yet. */
  texts: WatchTexts = GERMAN,
) {
  const [known, setKnown] = useState<{ id: string; state: WatchState } | null>(
    null,
  );
  const asked = useRef(0);
  const state =
    target && known?.id === target.id ? known.state : ("none" as WatchState);
  const items: MenuItem[] = target
    ? [
        {
          id: "watch",
          label: state === "watching" ? texts.unwatch : texts.watch,
          icon: "eye",
        },
        {
          id: "mute",
          label: state === "muted" ? texts.unmute : texts.mute,
          icon: state === "muted" ? "bell" : "bellOff",
        },
      ]
    : [];

  async function load(isOpen: boolean) {
    if (!isOpen || !target) return;
    const turn = ++asked.current;
    const next = await getWatchAction(target.kind, target.id).catch(() => null);
    // What was chosen in the meantime counts.
    if (next && turn === asked.current) {
      setKnown({ id: target.id, state: next });
    }
  }

  async function change(chosen: "watch" | "mute") {
    const { kind, id } = target!;
    const on = chosen === "watch" ? "watching" : "muted";
    const next = state === on ? "none" : on;
    asked.current++;
    const done = await setWatchAction(kind, id, next).catch(() => null);
    if (!done) return tell("error", texts.failed);
    setKnown({ id, state: done });
    const undone = chosen === "watch" ? texts.unwatched : texts.unmuted;
    tell("info", done === "none" ? undone : texts[done]);
  }

  return {
    items,
    load: (isOpen: boolean) => void load(isOpen),
    /** True when the entry was one of these. */
    select(id: string): boolean {
      if (!target || (id !== "watch" && id !== "mute")) return false;
      void change(id);
      return true;
    },
  };
}

/** Puts them before what destroys something or stands apart at the end. */
export function withWatch(items: MenuItem[], watch: MenuItem[]): MenuItem[] {
  const at = items.findIndex((item) => item.separated || item.danger);
  if (watch.length === 0) return items;
  if (at < 0) return [...items, ...watch];
  return [
    ...items.slice(0, at),
    ...watch,
    { ...items[at]!, separated: true },
    ...items.slice(at + 1),
  ];
}

/** What came of it, where there is no other place to say it. */
export const SaidLine = ({ tone, text }: Said) => (
  <p
    role="status"
    className={`text-sm ${tone === "error" ? "text-negative" : "text-muted"}`}
  >
    {text}
  </p>
);

/** The same in the language of the page. */
export function useWatchTexts(): WatchTexts {
  const t = useTranslations("frame.watch");
  return Object.fromEntries(
    Object.keys(GERMAN).map((key) => [key, t(key as keyof WatchTexts)]),
  ) as WatchTexts;
}
