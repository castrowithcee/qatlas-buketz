"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { INVITATION_DAYS } from "@/lib/invitations";
import { tooManyInvitations } from "@/lib/rate-limit/wait";
import {
  changeShare,
  endShare,
  findShareCandidate,
  invitePerson,
  listPageShares,
  listShareGroupCandidates,
  sharePageWithAccount,
  sharePageWithGroup,
  type InvitePersonResult,
  type ListPageSharesResult,
} from "@/lib/shares";

// The shares of a page, for its sheet. Nothing here refreshes: no view shows them.

export type ShareList = Omit<
  Extract<ListPageSharesResult, { status: "ok" }>,
  "status"
> & {
  /** Names of the groups that have no share of the page yet. */
  groups: string[];
};
export type ShareAnswer = {
  tone: "info" | "error";
  message: string;
  /** As it is now. Null: the account may not share the page, or not any more. Missing: unknown. */
  list?: ShareList | null;
};

const PAGE_GONE =
  "Diese Seite gibt es hier nicht mehr, oder du darfst sie nicht mehr teilen.";
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";

async function read(actor: Actor, pageId: string): Promise<ShareList | null> {
  const [shares, groups] = await Promise.all([
    listPageShares(actor, pageId),
    listShareGroupCandidates(actor, pageId),
  ]);
  if (shares.status !== "ok" || !groups) return null;
  return {
    shares: shares.shares,
    roles: shares.roles,
    takesGroups: shares.takesGroups,
    canInvite: shares.canInvite,
    groups: groups.map(({ name }) => name),
  };
}

const signedOut: ShareAnswer = { tone: "error", message: SIGNED_OUT };
const invalid: ShareAnswer = { tone: "error", message: INVALID };

async function answer(
  actor: Actor,
  pageId: string,
  tone: ShareAnswer["tone"],
  message: string,
): Promise<ShareAnswer> {
  const list = await read(actor, pageId);
  return list
    ? { tone, message, list }
    : { tone: "error", message: PAGE_GONE, list };
}

export async function loadSharesAction(pageId: string): Promise<ShareAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return signedOut;
  return answer(actor, String(pageId), "info", "");
}

const REFUSED: Record<
  Exclude<InvitePersonResult["status"], "shared" | "invited" | "limited">,
  string
> = {
  not_found: PAGE_GONE,
  forbidden: PAGE_GONE,
  unauthenticated: SIGNED_OUT,
  invalid_role: "Diese Rolle gibt es hier nicht. Wähle eine andere.",
  already_shared:
    "Hier ist die Seite schon freigegeben. Ändere die Freigabe in der Liste.",
  own_account: "Das bist du selbst. Du siehst die Seite an ihrem Ort.",
  not_workspace_member:
    "Die Einladung wurde gerade angenommen oder zurückgezogen. Versuche es erneut.",
  unknown_group: "Diese Gruppe gibt es nicht mehr.",
  takes_no_groups:
    "Ein persönlicher Bereich lässt sich nur mit einzelnen Personen teilen.",
  invalid_email: "Gib eine gültige E-Mail-Adresse an.",
  may_not_invite:
    "Zu dieser Adresse gibt es im Workspace niemanden. Neue Personen lädt ein Owner oder Admin des Workspace ein.",
  totp_required:
    "Wer Personen in den Workspace einlädt, braucht die Zwei-Faktor-Anmeldung. Richte sie zuerst in deinem Konto ein.",
  role_not_assignable: "Du darfst hier niemanden als Gast einladen.",
  owner_only:
    "Für diese Adresse ist eine Rolle mit Verwaltungsrechten offen, die dir fehlen. Die Einladung eines Owners ändert nur ein Owner.",
  already_member: "Die Person ist gerade dazugekommen. Versuche es erneut.",
  account_exists:
    "Zu dieser Adresse gibt es bereits ein Konto. Versuche es erneut.",
  mail_failed:
    "Die Einladung konnte nicht verschickt werden. Versuche es später erneut oder bitte die Verwaltung der Instanz, den Mailversand zu prüfen.",
};

const INPUT = z.object({
  pageId: z.guid(),
  /** An address or the name of a group. */
  who: z.string().max(500),
  roleId: z.guid(),
  subpages: z.boolean(),
});

/** Shares with a group by its name or a person by the address, whom it invites if nobody has it. */
export async function sharePageAction(
  input: z.infer<typeof INPUT>,
): Promise<ShareAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return signedOut;
  const parsed = INPUT.safeParse(input);
  if (!parsed.success) return invalid;
  const { pageId, roleId, subpages } = parsed.data;
  const who = parsed.data.who.trim();
  const say = (tone: ShareAnswer["tone"], message: string) =>
    answer(actor, pageId, tone, message);

  const candidates = await listShareGroupCandidates(actor, pageId);
  if (!candidates) return say("error", PAGE_GONE);
  const [group, another] = candidates.filter(
    ({ name }) => name.toLowerCase() === who.toLowerCase(),
  );
  // Names are not unique, and the wrong group must not get access.
  if (another) {
    return say(
      "error",
      "Mehrere Gruppen heißen so. Gib der gemeinten zuerst einen eigenen Namen.",
    );
  }
  if (group) {
    const result = await sharePageWithGroup(actor, pageId, group.id, {
      roleId,
      subpages,
    });
    return result.status === "shared"
      ? say(
          "info",
          `Die Gruppe „${group.name}“ findet die Seite jetzt unter „Mit mir geteilt“.`,
        )
      : say("error", REFUSED[result.status]);
  }
  if (!who.includes("@")) {
    return say(
      "error",
      candidates.length > 0
        ? "Eine Gruppe mit diesem Namen lässt sich hier nicht hinzufügen. Eine Person gibst du mit ihrer E-Mail-Adresse an."
        : REFUSED.invalid_email,
    );
  }

  const found = await findShareCandidate(actor, pageId, who);
  if (found.status !== "ok" && found.status !== "not_workspace_member") {
    return say("error", REFUSED[found.status]);
  }
  const result =
    found.status === "ok"
      ? await sharePageWithAccount(actor, pageId, found.candidate.accountId, {
          roleId,
          subpages,
        })
      : await invitePerson(await headers(), pageId, {
          email: who,
          roleId,
          subpages,
        });
  switch (result.status) {
    case "shared":
      return say(
        "info",
        found.status !== "ok"
          ? `${who} gehört jetzt als Gast zum Workspace und sieht nur diese Freigabe.`
          : found.candidate.seesPlace
            ? `${found.candidate.name} sieht die Seite schon an ihrem Ort. Die Freigabe wirkt nur, wo sie mehr erlaubt.`
            : `${found.candidate.name} findet die Seite jetzt unter „Mit mir geteilt“.`,
      );
    case "invited":
      return say(
        "info",
        result.mailed
          ? `Einladung an ${who} verschickt. Der Link gilt ${INVITATION_DAYS} Tage.`
          : `${who} ist schon eingeladen und sieht die Seite, sobald die Einladung angenommen ist.`,
      );
    case "limited":
      return say("error", tooManyInvitations(result.retryAfter));
    default:
      return say("error", REFUSED[result.status]);
  }
}

const SHARE = z.object({
  pageId: z.guid(),
  shareId: z.guid(),
  version: z.int().positive(),
});
const CHANGE = SHARE.extend({
  roleId: z.guid().optional(),
  subpages: z.boolean().optional(),
});
const NOT_CHANGED = {
  not_found: "Diese Freigabe gibt es nicht mehr.",
  invalid_role: REFUSED.invalid_role,
  version_conflict:
    "Die Freigabe wurde inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
};

export async function changeShareAction(
  input: z.infer<typeof CHANGE>,
): Promise<ShareAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return signedOut;
  const parsed = CHANGE.safeParse(input);
  if (!parsed.success) return invalid;
  const { pageId, shareId, ...change } = parsed.data;
  const { status } = await changeShare(actor, shareId, change);
  return status === "changed"
    ? answer(actor, pageId, "info", "Freigabe geändert.")
    : answer(actor, pageId, "error", NOT_CHANGED[status]);
}

export async function endShareAction(
  input: z.infer<typeof SHARE>,
): Promise<ShareAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) return signedOut;
  const parsed = SHARE.safeParse(input);
  if (!parsed.success) return invalid;
  const { pageId, shareId, version } = parsed.data;
  const { status } = await endShare(actor, shareId, version);
  return status === "ended"
    ? answer(actor, pageId, "info", "Zugriff entzogen.")
    : answer(actor, pageId, "error", NOT_CHANGED[status]);
}
