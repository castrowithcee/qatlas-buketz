"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { getSessionActor } from "@/lib/auth/access";
import { addLink, removeLink } from "@/lib/links";
import {
  findLinkTargets,
  type FoundKind,
  type TargetHit,
} from "@/lib/links/targets";
import type { TargetKind } from "@/lib/links/address";

const TARGET = ["page", "task", "project"] as const;
const SOURCE = z.object({
  kind: z.enum([...TARGET, "base_entry"]),
  id: z.string().max(64),
});
const KIND = z.enum([...TARGET, "board", "base"]);
const INPUT = z.object({
  text: z.string().max(500),
  kinds: z.array(KIND).max(4),
  browse: z.boolean().optional(),
});
const END = z.object({ kind: z.enum(["page", "task", "board"]), id: z.uuid() });

const SIGNED_OUT =
  "Du bist nicht mehr angemeldet. Melde dich in einem neuen Tab an und versuche es dann erneut.";
const GONE =
  "Das gibt es hier nicht mehr oder du siehst es nicht. Lade die Seite neu.";

const sessionActor = async () => getSessionActor(await headers());
const text = (form: FormData, name: string) => String(form.get(name) ?? "");

/** Targets to name, link or show from a page, task, project or entry of a base. Null when the source is not seen. */
export async function findTargetsAction<K extends FoundKind = TargetKind>(
  source: z.infer<typeof SOURCE>,
  input: Omit<z.infer<typeof INPUT>, "kinds"> & { kinds: K[] },
): Promise<TargetHit<K>[] | null> {
  const actor = await sessionActor();
  const from = SOURCE.safeParse(source);
  const asked = INPUT.safeParse(input);
  if (!actor || !from.success || !asked.success) return null;
  return findLinkTargets(actor, from.data, {
    ...asked.data,
    kinds: asked.data.kinds as K[],
  });
}

export type TargetsAnswer =
  | { status: "found"; query: string; hits: TargetHit[] }
  | { status: "refused"; query: string; message: string };

/** The same for a form. */
export async function searchTargetsAction(
  _previous: TargetsAnswer | null,
  form: FormData,
): Promise<TargetsAnswer> {
  const query = text(form, "query");
  const hits = await findTargetsAction(
    {
      kind: text(form, "fromKind") as z.infer<typeof SOURCE>["kind"],
      id: text(form, "fromId"),
    },
    {
      text: query,
      kinds: text(form, "kinds").split(",") as TargetKind[],
    },
  );
  return hits
    ? { status: "found", query, hits }
    : { status: "refused", query, message: GONE };
}

export type LinkAnswer =
  { status: "done" } | { status: "refused"; message: string };

const REFUSALS = {
  not_found: GONE,
  target_not_found: "Das Ziel gibt es nicht mehr oder du siehst es nicht.",
  forbidden: "Dafür fehlt dir die Berechtigung.",
  other_workspace: "Beide müssen zum selben Workspace gehören.",
  unsupported: "Diese beiden lassen sich nicht verknüpfen.",
  link_not_found: "Diese Verknüpfung gibt es nicht mehr.",
} as const;

/** Adds (intent add) or removes a link by hand. */
export async function changeLinkAction(
  _previous: LinkAnswer | null,
  form: FormData,
): Promise<LinkAnswer> {
  const refused = (message: string): LinkAnswer => ({
    status: "refused",
    message,
  });
  const actor = await sessionActor();
  if (!actor) return refused(SIGNED_OUT);
  const from = END.safeParse({
    kind: text(form, "fromKind"),
    id: text(form, "fromId"),
  });
  const to = END.safeParse({
    kind: text(form, "toKind"),
    id: text(form, "toId"),
  });
  const intent = text(form, "intent");
  if (!from.success || !to.success || !["add", "remove"].includes(intent)) {
    return refused("Die Anfrage ist unvollständig. Lade die Seite neu.");
  }
  const change = intent === "add" ? addLink : removeLink;
  const result = await change(actor, from.data, to.data);
  // Also when somebody else was faster: show what holds now.
  if (result.status !== "forbidden") refresh();
  return result.status === "ok" || result.status === "removed"
    ? { status: "done" }
    : refused(REFUSALS[result.status]);
}
