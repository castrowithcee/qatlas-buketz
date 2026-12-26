"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { getPage } from "@/lib/pages";
import type { AdministrationDenied } from "@/lib/permissions";
import {
  allowPublicApps,
  allowPublicShares,
  changePublicShare,
  endPublicShare,
  getPublication,
  previewPublication,
  publish,
  type PublicTarget,
} from "@/lib/shares";

// The public link of a page or teamspace, for those who manage its place. Only they get its address.

export type PublicState = {
  share: {
    id: string;
    version: number;
    url: string;
    searchable: boolean;
  } | null;
  /** What makes it public besides. */
  inherited: { kind: "page" | "teamspace"; title: string } | null;
  refused: "personal_area" | "switched_off" | null;
};
export type PublicAnswer = {
  tone: "info" | "error";
  message: string;
  /** As it is now. Null: the account may not publish it, or not any more. Missing: unknown. */
  state?: PublicState | null;
};

const GONE =
  "Das gibt es nicht mehr, oder du darfst es nicht mehr veröffentlichen.";
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";
const REFUSED = {
  not_found: GONE,
  forbidden: GONE,
  personal_area: "Inhalte aus einem persönlichen Bereich sind nie öffentlich.",
  switched_off:
    "Der Owner hat öffentliche Freigaben für diesen Workspace abgeschaltet.",
  already_public: "Es ist inzwischen schon öffentlich.",
  version_conflict:
    "Die Freigabe wurde inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
} as const;

const TARGET = z.object({ kind: z.enum(["page", "teamspace"]), id: z.guid() });
const SHARE = z.object({
  target: TARGET,
  shareId: z.guid(),
  version: z.int().positive(),
});

const signedOut: PublicAnswer = { tone: "error", message: SIGNED_OUT };
const invalid: PublicAnswer = { tone: "error", message: INVALID };
const currentActor = async () => getSessionActor(await headers());

async function answer(
  actor: Actor,
  target: PublicTarget,
  tone: PublicAnswer["tone"],
  message: string,
): Promise<PublicAnswer> {
  const found = await getPublication(actor, target);
  if (found.status !== "ok")
    return { tone: "error", message: GONE, state: null };
  const { share, inherited, refused } = found;
  // A page above is named by its title as it is now.
  const above =
    inherited?.target.kind === "page"
      ? await getPage(actor, inherited.target.id)
      : null;
  return {
    tone,
    message,
    state: {
      share: share && {
        id: share.id,
        version: share.version,
        searchable: share.searchable,
        url: new URL(share.path, readAuthEnv().publicUrl).href,
      },
      inherited: inherited && {
        kind: inherited.target.kind,
        title: above?.title ?? inherited.target.title,
      },
      refused,
    },
  };
}

export async function loadPublicationAction(
  target: PublicTarget,
): Promise<PublicAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = TARGET.safeParse(target);
  return parsed.success ? answer(actor, parsed.data, "info", "") : invalid;
}

export async function previewPublicationAction(
  target: PublicTarget,
): Promise<PublicAnswer & { preview?: { pages: number; files: number } }> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) return invalid;
  const result = await previewPublication(actor, parsed.data);
  if (result.status !== "ok") {
    return answer(actor, parsed.data, "error", REFUSED[result.status]);
  }
  const { pages, files } = result;
  return { tone: "info", message: "", preview: { pages, files } };
}

export async function publishAction(
  target: PublicTarget,
): Promise<PublicAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = TARGET.safeParse(target);
  if (!parsed.success) return invalid;
  const { status } = await publish(actor, parsed.data);
  // The globes everywhere follow.
  refresh();
  return status === "published"
    ? answer(actor, parsed.data, "info", "Veröffentlicht.")
    : answer(actor, parsed.data, "error", REFUSED[status]);
}

export async function setSearchableAction(
  input: z.infer<typeof SHARE> & { searchable: boolean },
): Promise<PublicAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = SHARE.extend({ searchable: z.boolean() }).safeParse(input);
  if (!parsed.success) return invalid;
  const { target, shareId, ...change } = parsed.data;
  const { status } = await changePublicShare(actor, shareId, change);
  return status === "changed"
    ? answer(actor, target, "info", "Gespeichert.")
    : answer(actor, target, "error", REFUSED[status]);
}

export async function endPublicShareAction(
  input: z.infer<typeof SHARE>,
): Promise<PublicAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = SHARE.safeParse(input);
  if (!parsed.success) return invalid;
  const { target, shareId, version } = parsed.data;
  const { status } = await endPublicShare(actor, shareId, version);
  refresh();
  return status === "ended"
    ? answer(actor, target, "info", "Freigabe beendet. Der Link ist ungültig.")
    : answer(actor, target, "error", REFUSED[status]);
}

const ALLOW = z.object({
  workspaceId: z.guid(),
  allowed: z.boolean(),
  version: z.int().positive(),
  confirmed: z.int().nonnegative().nullable(),
});

type Allowed<Asked> =
  { status: "changed" } | Asked | { status: "refused"; message: string };

/** Runs the switch of an owner, and says why nothing changed. */
async function allow<Asked extends { status: "confirmation_required" }>(
  input: z.infer<typeof ALLOW>,
  work: (
    actor: Actor,
    workspaceId: string,
    change: Omit<z.infer<typeof ALLOW>, "workspaceId">,
  ) => Promise<
    | { status: "changed" }
    | Asked
    | { status: "version_conflict" | AdministrationDenied }
  >,
): Promise<Allowed<Asked>> {
  const actor = await currentActor();
  if (!actor) return { status: "refused", message: SIGNED_OUT };
  const parsed = ALLOW.safeParse(input);
  if (!parsed.success) return { status: "refused", message: INVALID };
  const { workspaceId, ...change } = parsed.data;
  const result = await work(actor, workspaceId, change);
  switch (result.status) {
    case "confirmation_required":
      return result as Asked;
    case "changed":
      refresh();
      return { status: "changed" };
    case "version_conflict":
      refresh();
      return {
        status: "refused",
        message:
          "Die Einstellungen wurden inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
      };
    default:
      return {
        status: "refused",
        message: "Dafür fehlt dir die Berechtigung.",
      };
  }
}

export const allowPublicSharesAction = async (input: z.infer<typeof ALLOW>) =>
  allow<{ status: "confirmation_required"; shares: number }>(
    input,
    allowPublicShares,
  );

export const allowPublicAppsAction = async (input: z.infer<typeof ALLOW>) =>
  allow<{ status: "confirmation_required"; apps: number }>(
    input,
    allowPublicApps,
  );
