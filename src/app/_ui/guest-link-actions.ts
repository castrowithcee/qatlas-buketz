"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import {
  allowGuests,
  changeGuestLink,
  createGuestLink,
  endGuestLink,
  listGuestLinks,
  type GuestLink,
} from "@/lib/shares";

// The links with which guests come to a board, for those who manage its place.

export type GuestLinkState = {
  links: GuestLink[];
  /** Why there can be no other one. */
  refused: "personal_area" | "switched_off" | null;
};
export type GuestLinkAnswer = {
  tone: "info" | "error";
  message: string;
  /** As it is now. Null: the account may not manage it, or not any more. Missing: unknown. */
  state?: GuestLinkState | null;
};

const GONE = "Das gibt es nicht mehr, oder du darfst es nicht mehr teilen.";
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";
const REFUSED = {
  not_found: GONE,
  forbidden: GONE,
  personal_area: "In einem persönlichen Bereich gibt es keine Links für Gäste.",
  switched_off:
    "Der Owner hat Links für Gäste in diesem Workspace abgeschaltet.",
  too_many_links: `Mehr als ${GUEST_LIMITS.linksPerBoard} Links zugleich gibt es je Board nicht. Beende zuerst einen.`,
  invalid_expiry: `Der letzte Tag muss in der Zukunft liegen, höchstens ${GUEST_LIMITS.linkMaxDays} Tage voraus.`,
  version_conflict:
    "Der Link wurde inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
} as const;

const boardId = z.guid();
const settings = { canDraw: z.boolean(), expiresAt: z.iso.datetime() };
const NEW = z.object({ boardId, ...settings });
const LINK = z.object({ linkId: z.guid(), version: z.int().positive() });
const CHANGE = LINK.extend({ boardId, ...settings });
const END = LINK.extend({ boardId: boardId.nullable() });

const signedOut: GuestLinkAnswer = { tone: "error", message: SIGNED_OUT };
const invalid: GuestLinkAnswer = { tone: "error", message: INVALID };
const currentActor = async () => getSessionActor(await headers());

const DAY = 86_400_000;
/** The end of the last possible day is a few hours too late, and the clock of the database counts. */
function endOf(expiresAt: string): Date {
  const latest = Date.now() + GUEST_LIMITS.linkMaxDays * DAY - 60_000;
  const wanted = Date.parse(expiresAt);
  return new Date(
    wanted > latest && wanted < latest + DAY + 60_000 ? latest : wanted,
  );
}

async function answer(
  actor: Actor,
  boardId: string,
  tone: GuestLinkAnswer["tone"],
  message: string,
): Promise<GuestLinkAnswer> {
  const found = await listGuestLinks(actor, boardId);
  if (found.status !== "ok") {
    return { tone: "error", message: GONE, state: null };
  }
  const { links, refused } = found;
  return { tone, message, state: { links, refused } };
}

export async function loadGuestLinksAction(
  id: string,
): Promise<GuestLinkAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = boardId.safeParse(id);
  return parsed.success ? answer(actor, parsed.data, "info", "") : invalid;
}

/** `url`: the address of the new link, which nobody can read again. */
export async function createGuestLinkAction(
  input: z.input<typeof NEW>,
): Promise<GuestLinkAnswer & { url?: string }> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = NEW.safeParse(input);
  if (!parsed.success) return invalid;
  const { boardId, canDraw, expiresAt } = parsed.data;
  const result = await createGuestLink(actor, boardId, {
    canDraw,
    expiresAt: endOf(expiresAt),
  });
  if (result.status !== "created") {
    return answer(actor, boardId, "error", REFUSED[result.status]);
  }
  // The head of the board shows that there is one.
  refresh();
  return {
    ...(await answer(actor, boardId, "info", "Link angelegt.")),
    url: new URL(result.path, readAuthEnv().publicUrl).href,
  };
}

export async function changeGuestLinkAction(
  input: z.input<typeof CHANGE>,
): Promise<GuestLinkAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = CHANGE.safeParse(input);
  if (!parsed.success) return invalid;
  const { boardId, linkId, version, canDraw, expiresAt } = parsed.data;
  const { status } = await changeGuestLink(actor, linkId, {
    version,
    canDraw,
    expiresAt: endOf(expiresAt),
  });
  refresh();
  return status === "changed"
    ? answer(actor, boardId, "info", "Gespeichert.")
    : answer(actor, boardId, "error", REFUSED[status]);
}

/** Without a board from the list of an owner, who may not see the board itself. */
export async function endGuestLinkAction(
  input: z.input<typeof END>,
): Promise<GuestLinkAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = END.safeParse(input);
  if (!parsed.success) return invalid;
  const { boardId, linkId, version } = parsed.data;
  const { status } = await endGuestLink(actor, linkId, version);
  refresh();
  const said: GuestLinkAnswer =
    status === "ended"
      ? {
          tone: "info",
          message: "Link beendet. Wer darüber da war, ist getrennt.",
        }
      : { tone: "error", message: REFUSED[status] };
  return boardId ? answer(actor, boardId, said.tone, said.message) : said;
}

const ALLOW = z.object({
  workspaceId: z.guid(),
  allowed: z.boolean(),
  version: z.int().positive(),
  confirmed: z.int().nonnegative().nullable(),
});

export async function allowGuestsAction(
  input: z.input<typeof ALLOW>,
): Promise<
  | { status: "changed" }
  | { status: "confirmation_required"; links: number }
  | { status: "refused"; message: string }
> {
  const actor = await currentActor();
  if (!actor) return { status: "refused", message: SIGNED_OUT };
  const parsed = ALLOW.safeParse(input);
  if (!parsed.success) return { status: "refused", message: INVALID };
  const { workspaceId, ...change } = parsed.data;
  const result = await allowGuests(actor, workspaceId, change);
  if (result.status === "confirmation_required") return result;
  refresh();
  if (result.status === "changed") return result;
  return {
    status: "refused",
    message:
      result.status === "version_conflict"
        ? "Die Einstellungen wurden inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut."
        : "Dafür fehlt dir die Berechtigung.",
  };
}
