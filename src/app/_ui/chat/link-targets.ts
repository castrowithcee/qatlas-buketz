import { CHAT_LINK_TARGETS_MAX } from "@/lib/chat/rules";
import type { Change } from "../follow-changes";
import {
  isMomentary,
  type ChatApi,
  type ChatLinkTarget,
  type NamedObject,
} from "./api";
import { createStore, type Store } from "./store";

/** By linkKey, what the account may know of what messages name. Missing: not known yet. */
export type KnownTargets = ReadonlyMap<string, ChatLinkTarget>;
export const NO_TARGETS: KnownTargets = new Map();

export const linkKey = ({ kind, id }: NamedObject) => `${kind} ${id}`;

export type LinkTargets = Store<KnownTargets> & {
  /** Looks them up and keeps them up to date until the returned function is called. */
  show: (targets: readonly NamedObject[]) => () => void;
  changed: (change: Pick<Change, "type" | "kind" | "id">) => void;
  /** Changes may have passed unnoticed. */
  missed: () => void;
};

/** So long whatever is drawn at once is gathered, and changes that follow each other. */
const GATHER_MS = 20;
const QUIET_MS = 300;
const RETRY_MS = 5_000;

/** Of these any may show in what a target is called, where it is and who sees it. */
const SHARED = new Set([
  "workspace",
  "project",
  "teamspace",
  "personal",
  "symbol",
  "task_status",
  "role",
]);

/**
 * Asks once for each target, however many messages name it, and again for those that are shown when
 * something about them changed. One request is on its way at a time, so that a later answer is the
 * newer one.
 */
export function createLinkTargets(
  api: Pick<ChatApi, "linkTargets">,
): LinkTargets {
  const store = createStore<KnownTargets>(NO_TARGETS);
  const shown = new Map<string, { target: NamedObject; times: number }>();
  const wanted = new Set<string>();
  let isBusy = false;
  let timer: { at: number; id: ReturnType<typeof setTimeout> } | null = null;

  function plan(delay: number) {
    const at = Date.now() + delay;
    if (wanted.size === 0 || isBusy || (timer && timer.at <= at)) return;
    if (timer) clearTimeout(timer.id);
    timer = { at, id: setTimeout(() => void look(), delay) };
  }

  async function look() {
    timer = null;
    const keys = [...wanted]
      .filter((key) => shown.has(key))
      .slice(0, CHAT_LINK_TARGETS_MAX);
    for (const key of keys) wanted.delete(key);
    if (keys.length === 0) return wanted.clear();
    isBusy = true;
    let delay = 0;
    try {
      const found = await api.linkTargets(
        keys.map((key) => shown.get(key)!.target),
      );
      const now = new Map(store.snapshot());
      for (const target of found) {
        const key = linkKey(target);
        // Nobody would have heard of a change to another one meanwhile.
        if (shown.has(key)) now.set(key, target);
      }
      store.set(now);
    } catch (error) {
      if (isMomentary(error)) {
        for (const key of keys) wanted.add(key);
        delay = RETRY_MS;
      }
    }
    isBusy = false;
    plan(delay);
  }

  /** What is not shown is forgotten instead, and asked for once it is shown again. */
  function renew(isMeant: (key: string) => boolean) {
    const now = new Map(store.snapshot());
    for (const key of now.keys()) {
      if (isMeant(key) && !shown.has(key)) now.delete(key);
    }
    if (now.size < store.snapshot().size) store.set(now);
    for (const key of shown.keys()) if (isMeant(key)) wanted.add(key);
    plan(QUIET_MS);
  }

  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    show(targets) {
      for (const target of targets) {
        const key = linkKey(target);
        const times = shown.get(key)?.times ?? 0;
        shown.set(key, { target, times: times + 1 });
        if (times === 0 && !store.snapshot().has(key)) wanted.add(key);
      }
      plan(GATHER_MS);
      return () => {
        for (const target of targets) {
          const key = linkKey(target);
          const { times } = shown.get(key)!;
          if (times > 1) shown.set(key, { target, times: times - 1 });
          else shown.delete(key);
        }
      };
    },
    changed({ type, kind, id }) {
      const isShared =
        SHARED.has(type) ||
        (kind.startsWith("access_") && !type.startsWith("chat_"));
      if (isShared) renew(() => true);
      else renew((key) => key.endsWith(` ${id}`));
    },
    missed: () => renew(() => true),
  };
}
