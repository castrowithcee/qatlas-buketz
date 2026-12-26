"use client";

import { diffLines, diffWordsWithSpace } from "diff";
import type { ReactNode } from "react";
import { Button } from "./button";
import { Notice, TextArea } from "./form";
import { takeUnsent, type Unsent } from "./use-save";

/** Says that something is gone, but not why. */
export const UNAVAILABLE = "Nicht mehr verfügbar";

export type OwnText = { label: string; text: string };

/** Texts to read and to copy, for a place where they cannot be entered any more. */
export function OwnTexts({ texts }: { texts: OwnText[] }) {
  return texts.map(({ label, text }, index) => (
    <TextArea
      key={index}
      label={label}
      value={text}
      rows={Math.min(8, text.split("\n").length + 1)}
      readOnly
      onFocus={(event) => event.currentTarget.select()}
    />
  ));
}

/** Stands for inputs that can no longer be saved, with what was entered in them. */
export function LostInputs({
  texts,
  onDiscard,
  children,
}: {
  texts: OwnText[];
  onDiscard: () => void;
  /** Says why. */
  children: ReactNode;
}) {
  return (
    <div className="border-line rounded-box my-2 flex flex-col items-stretch gap-2 border p-3">
      <Notice tone="error">{children}</Notice>
      <OwnTexts texts={texts} />
      <Button className="self-start" onClick={onDiscard}>
        Eingabe verwerfen
      </Button>
    </div>
  );
}

/**
 * Takes the inputs below the prefix out of the store, for a place that is not available any more.
 * What is left holds nothing of the place: no name of a field and no text of others.
 */
export function takeOwnTexts(prefix: string): OwnText[] {
  return takeUnsent(prefix).flatMap((input) => {
    // Below a place the name still holds the task or entry, or that it is a setting. Below an app it holds the page,
    // the block and the entry.
    const name = input.name.replace(
      /^(task:[^:]+|table:[^:]+:entry:[^:]+|page:[^:]+:[^:]*:[^:]+|setting):/,
      "",
    );
    const label = labelOf(name);
    const text = label && ownText({ ...input, name });
    return label && text ? [{ label, text }] : [];
  });
}

// Signing out drops it like unsent input.
const handedOver = (accountId: string) => `buketz.unsent:lost:${accountId}`;
const awaitedAt = (accountId: string) => `buketz.unsent:lost-at:${accountId}`;

/**
 * Whether this document only waits for the next load. A refresh that ends meanwhile still shows its
 * answer here, and must leave the texts to the document that comes.
 */
let leaving = false;

/**
 * Keeps the texts across the next load of the page; false when this browser cannot. `address` is
 * where they are to be offered, if not wherever the load ends.
 */
export function handOver(
  accountId: string,
  texts: OwnText[],
  address?: string,
): boolean {
  try {
    sessionStorage.setItem(handedOver(accountId), JSON.stringify(texts));
    if (address) sessionStorage.setItem(awaitedAt(accountId), address);
    else if (!leaving) sessionStorage.removeItem(awaitedAt(accountId));
    leaving = true;
    return true;
  } catch {
    return false;
  }
}

/** What was handed over, only once in the next document; null when nothing got lost. */
export function takeHandedOver(accountId: string): OwnText[] | null {
  try {
    const text = sessionStorage.getItem(handedOver(accountId));
    if (!leaving) {
      sessionStorage.removeItem(handedOver(accountId));
      sessionStorage.removeItem(awaitedAt(accountId));
    }
    return text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The address the texts were handed over to when this is another one. WebKit cancels a refresh as
 * soon as a load begins, and Next.js then loads the address of the refresh instead.
 */
export function strayedFrom(accountId: string): string | null {
  try {
    const address = sessionStorage.getItem(awaitedAt(accountId));
    return address === window.location.href ? null : address;
  } catch {
    return null;
  }
}

/** Next.js leaves the data of the first load in the document, long after it was read. */
export function dropPageData() {
  for (const script of document.querySelectorAll("script:not([src])")) {
    if (script.textContent?.includes("__next_f")) script.remove();
  }
}

export function OfferedTexts({ texts }: { texts: OwnText[] }) {
  if (texts.length === 0) return null;
  return (
    <div className="flex w-full flex-col gap-3 text-left">
      <p className="text-sm">
        Dein nicht gespeicherter Text steht nur noch hier. Kopiere ihn, wenn du
        ihn noch brauchst.
      </p>
      <OwnTexts texts={texts} />
    </div>
  );
}

const LABELS: Record<string, string> = {
  title: "Titel",
  name: "Name",
  description: "Beschreibung",
  planned: "Geplant",
  deadline: "Deadline",
};

/** Undefined for what is only chosen, such as a status. */
function labelOf(name: string): string | undefined {
  if (name.startsWith("comment")) return "Kommentar";
  if (name.startsWith("field.")) return "Angabe";
  return LABELS[name];
}

const CHOSEN = /^(true|false|[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function ownText({ name, value, base }: Unsent): string {
  // Only its author changes a comment.
  if (name.startsWith("comment")) return (value as { body: string }).body;
  // A setting.
  if (typeof value === "string") return written(String(base), value);
  // The description of an entry of a base, with its revision.
  if (typeof (value as { text?: unknown }).text === "string") {
    const [before, now] = [base, value] as { text: string }[];
    return written(before!.text, now!.text);
  }
  const before = base as Record<string, string[] | undefined>;
  return Object.entries(value as Record<string, string[]>)
    .map(([input, texts]) =>
      written(
        before[input]?.join("\n") ?? "",
        texts.filter((text) => !CHOSEN.test(text)).join("\n"),
      ),
    )
    .filter(Boolean)
    .join(" ");
}

/** What was added to a text, which others may have written. */
function written(before: string, now: string): string {
  if (before === now) return "";
  // A date or a number means nothing in parts.
  if (before === "" || !/\p{L}/u.test(now)) return now;
  const changes =
    diffWordsWithSpace(before, now, { timeout: 500 }) ?? diffLines(before, now);
  // Spaces and signs that both texts happen to share still belong between the own words.
  return changes
    .filter(({ removed }) => !removed)
    .map(({ added, value }) =>
      added || !/[\p{L}\p{N}]/u.test(value) ? value : "\n",
    )
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
