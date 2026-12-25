"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { listLinkingEntries } from "@/lib/bases";
import { ENTRIES_PER_PAGE, toEntryRows } from "./linking-entries";

const INPUT = z.object({
  kind: z.enum(["page", "task", "project"]),
  id: z.uuid(),
  after: z.tuple([z.uuid(), z.uuid()]),
});

/** The next page of the entries that link to an object. Null when there is no answer for it. */
export async function loadLinkingEntriesAction(
  kind: string,
  id: string,
  after: string,
) {
  const actor = await getSessionActor(await headers());
  const input = INPUT.safeParse({ kind, id, after: after.split(":") });
  if (!actor || !input.success) return null;
  const [fieldId, entryId] = input.data.after;
  const list = await listLinkingEntries(actor, input.data.kind, input.data.id, {
    limit: ENTRIES_PER_PAGE,
    after: { fieldId, entryId },
  });
  return list && toEntryRows(list);
}
