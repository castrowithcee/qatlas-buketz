"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { readFileStates } from "@/lib/files";
import { MAX_TITLES } from "../titles";

const IDS = z.array(z.string().max(64)).max(MAX_TITLES);

/** The scan state of those files that the account may see. */
export async function loadFileStatesAction(ids: string[]) {
  const actor = await getSessionActor(await headers());
  const asked = IDS.safeParse(ids);
  return actor && asked.success ? readFileStates(actor, asked.data) : [];
}
