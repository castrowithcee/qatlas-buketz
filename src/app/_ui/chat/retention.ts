import type { ChatApi, ChatRetention } from "./api";
import { createLoop } from "./loop";
import { createStore } from "./store";

/** How long the workspace keeps messages, so that whoever reads the chat is told before a shorter time counts. */
export function createRetention(api: Pick<ChatApi, "retention">) {
  const store = createStore<ChatRetention | null>(null);
  const loop = createLoop(async () => store.set(await api.retention()));
  let isAsked = false;
  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    /** Somebody reads a channel. */
    ask() {
      if (isAsked) return;
      isAsked = true;
      loop.request();
    },
    /** It may be another one, which counts only once somebody has asked. */
    reload() {
      if (isAsked) loop.request();
    },
  };
}
