"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { SaveState } from "./save-state";

/**
 * Inputs that the server has not confirmed yet. They outlive the component that shows them, and in
 * sessionStorage also a reload; closing the tab drops them. A key starts with the id of the
 * account, so that nobody else is shown them, and goes on with the project, so that losing it finds
 * all of its inputs.
 */

export const projectKey = (accountId: string, projectId: string) =>
  `${accountId}:project:${projectId}:`;
export const taskKey = (accountId: string, projectId: string, taskId: string) =>
  `${projectKey(accountId, projectId)}task:${taskId}:`;

export type SaveAnswer<T> =
  /** The value as the server holds it, and the version of the object it is part of. */
  /** `notice`: an effect of the change that the person has to learn. */
  | { status: "saved"; value: T; version: number; notice?: string }
  /** With `current` somebody else changed the same value: the person has to choose. */
  | { status: "refused"; message: string; current?: T }
  /** The input was handed to another place, which saves it or leaves everything as it was. */
  | { status: "dropped" };

export type SaveEntry<T> = {
  value: T;
  /** The value that this one replaces. */
  base: T;
  state: SaveState;
  message?: string;
  current?: T;
  sending?: boolean;
  /** Send the newer value once the answer is there. */
  again?: boolean;
  /** Of a confirmed value. */
  version?: number;
  notice?: string;
};

/** Under the former name of the app, or what is unsent on a device would be lost. */
const PREFIX = "buketz.unsent:";
const ANSWER_TIMEOUT_MS = 20_000;
const NO_ANSWER: SaveAnswer<never> = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Deine Eingabe ist noch da. Prüfe die Verbindung und deine Anmeldung und sende sie erneut.",
};

const entries = new Map<string, SaveEntry<unknown> | undefined>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function read<T>(key: string): SaveEntry<T> | undefined {
  if (!entries.has(key)) {
    let kept: SaveEntry<unknown> | undefined;
    try {
      const text = sessionStorage.getItem(PREFIX + key);
      if (text) kept = { ...JSON.parse(text), state: "local" };
    } catch {
      // No storage, or nothing readable: there is no kept input.
    }
    entries.set(key, kept);
  }
  return entries.get(key) as SaveEntry<T> | undefined;
}

function keep(key: string, entry: SaveEntry<unknown> | undefined) {
  entries.set(key, entry);
  try {
    if (entry && entry.state !== "confirmed") {
      const { value, base } = entry;
      sessionStorage.setItem(PREFIX + key, JSON.stringify({ value, base }));
    } else {
      sessionStorage.removeItem(PREFIX + key);
    }
  } catch {
    // Without storage the input still outlives the component, only not a reload.
  }
}

function put(key: string, entry: SaveEntry<unknown> | undefined) {
  keep(key, entry);
  listeners.forEach((listener) => listener());
}

const isUnsent = (key: string) => {
  const entry = read(key);
  return entry !== undefined && entry.state !== "confirmed";
};

/** Whether no input that this tab knows of still waits for the server. */
export function useAllSaved() {
  return useSyncExternalStore(
    subscribe,
    () =>
      [...entries.values()].every(
        (entry) => !entry || entry.state === "confirmed",
      ),
    () => true,
  );
}

/** Forgets every kept input of this tab, for signing out. */
export function dropUnsent() {
  entries.clear();
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX)) sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing was kept without storage.
  }
}

/** An input that the server has not confirmed; `name` is what follows the prefix in its key. */
export type Unsent = { name: string; value: unknown; base: unknown };

export function unsentBelow(prefix: string): Unsent[] {
  const keys = new Set(entries.keys());
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX)) keys.add(key.slice(PREFIX.length));
    }
  } catch {
    // Nothing was kept without storage.
  }
  return [...keys]
    .filter((key) => key.startsWith(prefix) && isUnsent(key))
    .map((key) => {
      const { value, base } = read(key)!;
      return { name: key.slice(prefix.length), value, base };
    });
}

export function useUnsent(prefix: string): Unsent[] {
  const found = useSyncExternalStore(
    subscribe,
    () => JSON.stringify(unsentBelow(prefix)),
    () => "[]",
  );
  return JSON.parse(found) as Unsent[];
}

export function discardUnsent(key: string) {
  if (!read(key)?.sending) put(key, undefined);
}

/** Takes what was entered out of the store, with everything else this tab kept below the prefix. */
export function takeUnsent(prefix: string): Unsent[] {
  const taken = unsentBelow(prefix);
  for (const { name } of taken) keep(prefix + name, undefined);
  for (const key of [...entries.keys()]) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
  listeners.forEach((listener) => listener());
  return taken;
}

/** The outcome of a form that the browser sent without JavaScript. */
export function outcomeOf<T>(
  answer:
    | { status: "saved"; value: T; version: number }
    | { status: "refused"; message: string; entered: T; current?: T }
    | null,
  base: T,
): SaveEntry<T> | undefined {
  if (!answer) return undefined;
  if (answer.status === "saved") {
    const { value, version } = answer;
    return { value, base: value, state: "confirmed", version };
  }
  const { entered, message, current } = answer;
  return { value: entered, base, state: "failed", message, current };
}

type Send<T> = (value: T, base: T) => Promise<SaveAnswer<T>>;

/** The answer, also when the request fails or there is none. */
async function answerOf<T>(
  sent: Promise<SaveAnswer<T>>,
): Promise<SaveAnswer<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<SaveAnswer<never>>((resolve) => {
    timer = setTimeout(() => resolve(NO_ANSWER), ANSWER_TIMEOUT_MS);
  });
  try {
    return await Promise.race([sent, late]);
  } catch {
    return NO_ANSWER;
  } finally {
    clearTimeout(timer);
  }
}

/** One request at a time per key: the next one is based on what the last one stored. */
async function run<T>(key: string, send: Send<T>) {
  for (;;) {
    const { value, base } = read<T>(key)!;
    put(key, { value, base, state: "local", sending: true });
    const answer = await answerOf(send(value, base));
    const now = read<T>(key);
    // Taken or dropped meanwhile: nothing of it may come back.
    if (!now) return;
    if (answer.status === "dropped") {
      put(key, undefined);
      return;
    }
    if (answer.status === "refused") {
      const { message, current } = answer;
      put(key, {
        value: now.value,
        base: now.base,
        state: "failed",
        message,
        current,
      });
      return;
    }
    if (now.value === value) {
      put(key, {
        value: answer.value,
        base: answer.value,
        state: "confirmed",
        version: answer.version,
        notice: answer.notice,
      });
      return;
    }
    put(key, { value: now.value, base: answer.value, state: "local" });
    if (!now.again) return;
  }
}

const same = (a: unknown, b: unknown) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/** How many components show a key: the mark of a confirmed value goes with the last of them. */
const shown = new Map<string, number>();

type Saved<T> = {
  key: string;
  /** What the page was rendered with, and the version it belongs to. */
  value: T;
  version: number;
  /**
   * `value` is what the person saw when they opened the input, not what the page shows now: it
   * stays the basis of the change and says nothing about what is stored meanwhile.
   */
  pinned?: boolean;
  /** The outcome of a form that was sent before or without JavaScript. */
  initial?: SaveEntry<T>;
};

/** What `useSave` knows of a value, for a place that shows it without changing it. */
export function useSaved<T>({
  key,
  value,
  version,
  pinned = false,
  initial,
}: Saved<T>) {
  const [first] = useState(() => {
    if (initial && typeof window !== "undefined") keep(key, initial);
    return initial;
  });
  const entry = useSyncExternalStore(
    subscribe,
    () => read<T>(key),
    () => first,
  );
  // The answer of an action arrives before the page it refreshes.
  const confirmed =
    entry?.state === "confirmed" && entry.version! > version
      ? entry.value
      : value;
  const unsent = entry && entry.state !== "confirmed" ? entry : undefined;

  // An answer that got lost: the refreshed page shows that the value was stored.
  const stored =
    !pinned &&
    unsent !== undefined &&
    !unsent.sending &&
    same(unsent.value, confirmed);
  useEffect(() => {
    if (stored) {
      put(key, { value, base: value, state: "confirmed", version });
    }
  }, [stored, key, value, version]);

  // The mark belongs to what was just done, not to the next time the value is shown.
  useEffect(() => {
    shown.set(key, (shown.get(key) ?? 0) + 1);
    return () => {
      const left = shown.get(key)! - 1;
      shown.set(key, left);
      if (left > 0) return;
      shown.delete(key);
      if (!isUnsent(key) && entries.get(key)) put(key, undefined);
    };
  }, [key]);

  return {
    /** What the input shows. */
    value: unsent ? unsent.value : confirmed,
    /** What the server holds, as far as known. */
    confirmed,
    state:
      entry?.state === "confirmed" && !same(entry.value, confirmed)
        ? undefined
        : entry?.state,
    unsent: unsent !== undefined,
    sending: unsent?.sending === true,
    notice: entry?.state === "confirmed" ? entry.notice : undefined,
    message: unsent?.message,
    /** The value of somebody else that stands against the entered one. */
    current: unsent?.current,
    base: unsent?.current ?? unsent?.base ?? confirmed,
  };
}

/**
 * One value that is saved on its own: what is entered stays until the server confirms it, across
 * failures, closing and reloading. Every place with the same key shares the state.
 */
export function useSave<T>({ send, ...shows }: Saved<T> & { send: Send<T> }) {
  const { key } = shows;
  const saved = useSaved(shows);
  const { confirmed } = saved;

  function start() {
    const now = read<T>(key);
    if (!now || now.state === "confirmed") return;
    if (now.sending) put(key, { ...now, again: true });
    else void run(key, send);
  }

  return {
    ...saved,
    edit(next: T) {
      const now = read<T>(key);
      const open = now && now.state !== "confirmed" ? now : undefined;
      if (!open?.sending && same(next, confirmed)) put(key, undefined);
      else if (open) {
        // A refusal for another value no longer holds, the choice between two still does.
        put(key, {
          ...open,
          value: next,
          ...(open.current === undefined && {
            state: "local" as const,
            message: undefined,
          }),
        });
      } else put(key, { value: next, base: confirmed, state: "local" });
    },
    save: start,
    /** Drops what was entered. */
    discard: () => discardUnsent(key),
    /** Decides for the entered value against the current one. */
    overwrite() {
      const now = read<T>(key);
      if (now?.current === undefined) return;
      put(key, { ...now, base: now.current });
      start();
    },
  };
}

export type Saving<T> = ReturnType<typeof useSave<T>>;
