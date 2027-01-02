import { useSyncExternalStore } from "react";
import type { Lock } from "./lock-people";
import {
  hasChanges,
  readChanges,
  removeAccountChanges,
  removePageChanges,
} from "./local-changes";

/**
 * The pages, descriptions and boards this tab has open for writing, as far as the rest of the app has to know them. Loaded with every place,
 * so nothing of the editor is imported here.
 */

export type OpenPage = {
  accountId: string;
  /** Project or teamspace. Null for a page that is shared with the account. */
  placeId: string | null;
  /** Of the document at the service, another one for a page and a task with the same ID. */
  name: string;
  /**
   * It can no longer be written, without a reason because it can no longer be seen. Done when nothing of it is left on
   * the device.
   */
  lose: (reason?: "read_only" | "gone") => Promise<void>;
  /** Something that is not stored may be nowhere but in this tab: the device does not keep it, or not yet. */
  isOnlyHere: () => boolean;
  /** Forgets everything not stored, without offering it. */
  forget: () => Promise<void>;
};

/** Own text that will not be stored, and why. */
export type RescuedText = {
  text: string;
  reason: "read_only" | "gone" | "refused" | "too_large" | "removed" | Lock;
  /** Of the description of a task, not of a page. */
  isTask?: boolean;
};

const pages = new Set<OpenPage>();
let rescued: readonly RescuedText[] = [];
const listeners = new Set<() => void>();

function setRescued(texts: readonly RescuedText[]) {
  rescued = texts;
  listeners.forEach((listener) => listener());
}

/** Other tabs of the browser have to forget the texts of an account that signs out, too. */
export const SIGNED_OUT = "qatlas-one-signed-out";
let channel: BroadcastChannel | null = null;

export function addOpenPage(page: OpenPage): () => void {
  if (!channel) {
    channel = new BroadcastChannel(SIGNED_OUT);
    channel.onmessage = ({ data }) => void forgetPages(String(data));
  }
  pages.add(page);
  return () => void pages.delete(page);
}

/** The account can no longer see this place. */
export async function losePages(placeId: string) {
  await Promise.all(
    [...pages]
      .filter((page) => page.placeId === placeId)
      .map((page) => page.lose()),
  );
}

/**
 * The description can no longer be written by the account: offers what is not stored of it, from an open editor and
 * from this device.
 */
export async function loseDescription(
  accountId: string,
  name: string,
  reason: "read_only" | "gone",
) {
  await Promise.all(
    [...pages]
      .filter((page) => page.accountId === accountId && page.name === name)
      .map((page) => page.lose(reason)),
  );
  for (const text of await takeKeptTexts(accountId, name)) {
    offerText({ reason, text, isTask: true });
  }
}

/** Whether something that was written there is only on this device. */
export const hasKeptTexts = (accountId: string, name: string) =>
  readChanges(accountId, name).then(
    (changes) => changes.length > 0,
    () => false,
  );

/** What that is. The device forgets it. */
export async function takeKeptTexts(
  accountId: string,
  name: string,
): Promise<string[]> {
  try {
    const changes = await readChanges(accountId, name);
    if (changes.length > 0) await removePageChanges(accountId, name);
    return changes.map(({ text }) => text).filter(Boolean);
  } catch {
    // Without storage there is nothing.
    return [];
  }
}

async function forgetPages(accountId: string) {
  setRescued([]);
  await Promise.all(
    [...pages]
      .filter((page) => page.accountId === accountId)
      .map((page) => page.forget()),
  );
}

/** Whether there is text of the account on this device or in this tab that is not stored. */
export const hasUnsavedPages = async (accountId: string) =>
  (await hasChanges(accountId).catch(() => false)) ||
  [...pages].some((page) => page.accountId === accountId && page.isOnlyHere());

/** Removes everything of the account from this device. */
export async function forgetAccount(accountId: string) {
  const signedOut = new BroadcastChannel(SIGNED_OUT);
  signedOut.postMessage(accountId);
  signedOut.close();
  await forgetPages(accountId);
  // Without storage there is nothing to remove.
  await removeAccountChanges(accountId).catch(() => {});
}

export const offerText = (text: RescuedText) => setRescued([...rescued, text]);
export const dismissText = () => setRescued(rescued.slice(1));

/** All texts not offered yet, for a place that offers them by itself. */
export function takeRescuedTexts(): readonly RescuedText[] {
  const texts = rescued;
  setRescued([]);
  return texts;
}

/** The text to offer now. One after the other, each only once. */
export const useRescuedText = (): RescuedText | undefined =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => rescued[0],
    () => undefined,
  );
