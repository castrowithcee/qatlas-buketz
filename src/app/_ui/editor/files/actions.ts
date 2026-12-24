"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { readFileStates } from "@/lib/files";
import { readSharedFileStates } from "@/lib/shares";
import { MAX_TITLES } from "../titles";

const IDS = z.array(z.string().max(64)).max(MAX_TITLES);

/** The scan state of those files that a page shared with the account shows it. */
export async function loadSharedFileStatesAction(
  pageId: string,
  ids: string[],
) {
  const actor = await getSessionActor(await headers());
  const asked = IDS.safeParse(ids);
  return actor && asked.success
    ? readSharedFileStates(actor, String(pageId), asked.data)
    : [];
}

/** The scan state of those files that the account may see. */
export async function loadFileStatesAction(ids: string[]) {
  const actor = await getSessionActor(await headers());
  const asked = IDS.safeParse(ids);
  return actor && asked.success ? readFileStates(actor, asked.data) : [];
}
