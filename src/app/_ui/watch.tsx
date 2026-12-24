"use client";

import { useRef, useState } from "react";
import type { WatchedKind, WatchState } from "@/lib/notifications/rules";
import { Menu, type MenuItem } from "./menu";
import { getWatchAction, setWatchAction } from "./watch-actions";

export type WatchTarget = { kind: WatchedKind; id: string };
export type Tell = (tone: "info" | "error", text: string) => void;

const SAID = {
  watching: "Du bekommst Hinweise zu Änderungen",
  muted: "Nur noch Erwähnungen und Zuweisungen melden sich",
  watch: "Du beobachtest das nicht mehr",
  mute: "Stummschaltung aufgehoben",
};
const FAILED = "Das hat nicht geklappt. Versuche es noch einmal.";

/**
 * "Beobachten" and "Stummschalten" for a menu. The state is asked for when the menu opens (`load`),
 * not with each row of a list. Until it is there, an entry does what it says.
 */
export function useWatch(target: WatchTarget | null, tell: Tell) {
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
          label: state === "watching" ? "Nicht mehr beobachten" : "Beobachten",
          icon: "eye",
        },
        {
          id: "mute",
          label:
            state === "muted" ? "Stummschaltung aufheben" : "Stummschalten",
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
    if (!done) return tell("error", FAILED);
    setKnown({ id, state: done });
    tell("info", done === "none" ? SAID[chosen] : SAID[done]);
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

/** The menu of an object for whoever can do nothing with it but watch it. */
export function WatchMenu({
  target,
  name,
}: {
  target: WatchTarget;
  name: string;
}) {
  const [said, setSaid] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const watch = useWatch(target, (tone, text) => setSaid({ tone, text }));
  return (
    <>
      <Menu
        label={`Aktionen für ${name}`}
        look="quiet"
        icon="actions"
        items={watch.items}
        onSelect={(id) => void watch.select(id)}
        onToggle={watch.load}
      />
      <p
        role="status"
        className={`text-sm ${said?.tone === "error" ? "text-negative" : "text-muted"}`}
      >
        {said?.text}
      </p>
    </>
  );
}
