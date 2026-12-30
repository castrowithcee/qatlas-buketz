"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, type ReactNode } from "react";
import type { PagePlace } from "@/lib/pages";
import { NO_ANSWER } from "./button-run";
import { createPageAction } from "./page-actions";
import { reloadPlace } from "./page-tree-store";

/** How long the title of a new page is waited for. */
const ARRIVAL_MS = 30_000;

// One new page at a time, whatever asks for it.
let sending = false;
let coming: {
  pageId: string;
  /** The address it was asked for on: the lock holds as long as it is shown. */
  from: string;
  field: HTMLInputElement;
} | null = null;

/**
 * Phones open the keyboard only for a field that takes the focus during the tap, and keep it when
 * the focus moves on. This one stands in until the title of the new page is there.
 */
function keyboardField() {
  const field = document.createElement("input");
  field.setAttribute("aria-label", "Neue Seite wird angelegt");
  field.className = "fixed top-0 left-0 size-px opacity-0";
  // Outside of a modal dialog nothing takes the focus.
  (document.activeElement?.closest("dialog") ?? document.body).append(field);
  field.focus({ preventScroll: true });
  return field;
}

/**
 * For the title of a page: if it is the new one, what was typed while it was on its way, and null
 * for every other page.
 */
export function claimNewPage(pageId: string): string | null {
  if (coming?.pageId !== pageId) return null;
  const { field } = coming;
  coming = null;
  // After the title took the focus, so that the keyboard stays.
  setTimeout(() => field.remove());
  return field.value;
}

/**
 * Makes a new page by `make` and opens it with the title ready. Returns why that did not happen,
 * and null if it did or another one is on its way.
 */
export async function openNewPage(
  router: ReturnType<typeof useRouter>,
  placeId: string,
  make: () => Promise<
    | { status: "created"; pageId: string; href: string }
    | { status: "refused"; message: string }
  >,
): Promise<string | null> {
  const from = window.location.pathname;
  if (sending || coming?.from === from) return null;
  sending = true;
  const before = document.activeElement as HTMLElement | null;
  const field = keyboardField();
  const answer = await make().catch(() => ({
    status: "refused" as const,
    message: NO_ANSWER,
  }));
  sending = false;
  if (answer.status !== "created") {
    field.remove();
    before?.focus({ preventScroll: true });
    return answer.message;
  }
  const arrival = { pageId: answer.pageId, from, field };
  coming = arrival;
  setTimeout(() => {
    field.remove();
    if (coming === arrival) coming = null;
  }, ARRIVAL_MS);
  reloadPlace(placeId);
  startTransition(() => router.push(answer.href));
  return null;
}

/** Creates a page without asking anything and opens it, see openNewPage. */
export function createNewPage(
  router: ReturnType<typeof useRouter>,
  workspaceId: string,
  place: PagePlace,
  parentId: string | null,
): Promise<string | null> {
  return openNewPage(router, place.id, () =>
    createPageAction({
      workspaceId,
      place: { kind: place.kind, id: place.id },
      parentId,
    }),
  );
}

/** Every button that adds a page. */
export function NewPageButton({
  workspaceId,
  place,
  parentId = null,
  onRefused,
  label,
  title,
  className = "",
  children,
}: {
  workspaceId: string;
  place: PagePlace;
  /** Null for a top page of the place. */
  parentId?: string | null;
  onRefused: (message: string) => void;
  label?: string;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [isBusy, setBusy] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      data-tip={title}
      aria-description={title === label ? undefined : title}
      aria-busy={isBusy || undefined}
      data-new-page={parentId ?? place.id}
      className={`noscript:hidden ${className}`}
      // A held key would press it again and again.
      onKeyDown={(event) => {
        if (event.repeat && event.key === "Enter") event.preventDefault();
      }}
      onClick={async (event) => {
        // The second click of a double click.
        if (event.detail > 1) return;
        setBusy(true);
        const message = await createNewPage(
          router,
          workspaceId,
          place,
          parentId,
        );
        setBusy(false);
        if (message) onRefused(message);
      }}
    >
      {children}
    </button>
  );
}
