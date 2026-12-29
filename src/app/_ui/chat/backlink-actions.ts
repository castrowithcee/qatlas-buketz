"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { readAuthEnv } from "@/lib/auth/config";
import { listChatBacklinks } from "@/lib/chat";
import {
  CHAT_BACKLINKS_PER_PAGE,
  toBacklinkRows,
  type ChatBacklinkRows,
} from "./backlink-rows";

const INPUT = z.object({
  workspaceId: z.uuid(),
  kind: z.enum(["task", "page"]),
  id: z.uuid(),
  after: z.tuple([z.string().regex(/^\d{1,18}$/), z.uuid()]),
});

/** The next page of the messages that name an object. Null when there is no answer for it. */
export async function loadChatBacklinksAction(
  workspaceId: string,
  kind: string,
  id: string,
  after: string,
): Promise<ChatBacklinkRows | null> {
  const actor = await getSessionActor(await headers());
  const input = INPUT.safeParse({
    ...{ workspaceId, kind, id },
    after: String(after).split(":"),
  });
  if (!actor || !input.success) return null;
  const [key, last] = input.data.after;
  const page = await listChatBacklinks(actor, input.data.kind, id, {
    limit: CHAT_BACKLINKS_PER_PAGE,
    after: { key, id: last },
  });
  return (
    page && toBacklinkRows(workspaceId, page, readAuthEnv().publicUrl.origin)
  );
}
