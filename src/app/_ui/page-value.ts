import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import {
  changePage,
  getPageView,
  type Page,
  type PagePlace,
  type PageView,
} from "@/lib/pages";
import type { SaveAnswer } from "./use-save";

/** Which page an action is about that saves one of its values. */
export const PAGE_AT = {
  place: z.object({
    kind: z.enum(["project", "teamspace", "personal"]),
    id: z.guid(),
  }),
  pageId: z.guid(),
};

export const refused = <T>(message: string, current?: T): SaveAnswer<T> => ({
  status: "refused",
  message,
  ...(current !== undefined && { current }),
});
export const INCOMPLETE = "Die Anfrage ist unvollständig. Lade die Seite neu.";
export const GONE =
  "Diese Seite gibt es nicht mehr, oder du darfst sie nicht mehr sehen.";

export const RESTRICTED =
  "Diese Seite dürfen nur bestimmte Personen bearbeiten. Nichts wurde geändert.";
export const LOCKED = "Diese Seite ist gesperrt. Nichts wurde geändert.";
export const READ_ONLY = "Du darfst diese Seite nur noch lesen.";

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Stores one value of a page that is saved on its own. A change of somebody else to that value stands
 * against it; other changes of the page do not.
 */
export async function savePageValue<T>(
  /** `base`: the value that this one replaces. */
  {
    place,
    pageId,
    value,
    base,
  }: { place: PagePlace; pageId: string; value: T; base: T },
  {
    valueOf,
    changeOf,
    changed,
    invalid,
  }: {
    valueOf: (page: PageView | Page) => T;
    changeOf: (
      value: T,
    ) => Pick<
      Parameters<typeof changePage>[2],
      "title" | "labels" | "customFields"
    >;
    /** Says what somebody else made of it. */
    changed: (current: T) => string;
    /** Says why the value is not taken. */
    invalid: string;
  },
  /** How often it looks again when others changed the page just then, which is mostly another value. */
  tries = 3,
): Promise<SaveAnswer<T>> {
  const actor = await getSessionActor(await headers());
  if (!actor) return refused(SIGNED_OUT);
  const now = await getPageView(actor, place, pageId);
  if (!now) return refused(GONE);
  const current = valueOf(now);
  if (!same(current, base) && !same(current, value)) {
    return refused(changed(current), current);
  }
  const result = await changePage(actor, pageId, {
    version: now.version,
    ...changeOf(value),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return {
        status: "saved",
        value: valueOf(result.page),
        version: result.page.version,
      };
    case "invalid":
      return refused(invalid);
    case "version_conflict": {
      if (tries > 1) {
        return savePageValue(
          { place, pageId, value, base },
          { valueOf, changeOf, changed, invalid },
          tries - 1,
        );
      }
      const then = await getPageView(actor, place, pageId);
      if (!then) return refused(GONE);
      return same(valueOf(then), base)
        ? refused("Die Seite wurde inzwischen geändert. Sende erneut.")
        : refused(changed(valueOf(then)), valueOf(then));
    }
    case "restricted":
      return refused(RESTRICTED);
    case "locked":
      return refused(LOCKED);
    case "forbidden":
      return refused(READ_ONLY);
    default:
      return refused(GONE);
  }
}
