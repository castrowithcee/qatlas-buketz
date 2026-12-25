"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { SIGNED_OUT } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/task-request";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import {
  checkPublicDomain,
  getPublicDomain,
  removePublicDomain,
  setPublicDomain,
  type PublicDomain,
} from "@/lib/shares";

// The domain of a public teamspace, for those who manage it.

export type DomainAnswer = {
  tone: "info" | "error";
  message: string;
  /** As it is now, null: none. Missing: unknown. */
  domain?: PublicDomain | null;
};

const GONE = "Das gibt es nicht mehr, oder du darfst es nicht mehr verwalten.";
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";
const TAKEN =
  "Diese Domain ist schon bei einer anderen Freigabe bestätigt. Sie kann hier nicht verwendet werden.";
const REFUSED = {
  invalid:
    "Das ist kein gültiger Domainname. Gib nur den Namen ein, etwa hilfe.firma.de.",
  instance_domain:
    "Das ist die Domain dieser Instanz oder gehört zu ihr. Nimm eine eigene.",
  taken: TAKEN,
  not_public: "Der Teamspace ist nicht mehr öffentlich. Lade die Seite neu.",
  not_found: GONE,
  forbidden: GONE,
} as const;

const ID = z.guid();
const SET = z.object({ teamspaceId: ID, hostname: z.string().max(1000) });

const signedOut: DomainAnswer = { tone: "error", message: SIGNED_OUT };
const invalid: DomainAnswer = { tone: "error", message: INVALID };
const currentActor = async () => getSessionActor(await headers());

async function answer(
  actor: Actor,
  teamspaceId: string,
  tone: DomainAnswer["tone"],
  message: string,
): Promise<DomainAnswer> {
  const found = await getPublicDomain(actor, teamspaceId);
  return found.status === "ok"
    ? { tone, message, domain: found.domain }
    : { tone: "error", message: GONE };
}

export async function loadDomainAction(
  teamspaceId: string,
): Promise<DomainAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = ID.safeParse(teamspaceId);
  return parsed.success ? answer(actor, parsed.data, "info", "") : invalid;
}

export async function setDomainAction(
  input: z.infer<typeof SET>,
): Promise<DomainAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = SET.safeParse(input);
  if (!parsed.success) return invalid;
  const { teamspaceId, hostname } = parsed.data;
  const result = await setPublicDomain(actor, teamspaceId, hostname);
  return result.status === "set"
    ? { tone: "info", message: "Gespeichert.", domain: result.domain }
    : answer(actor, teamspaceId, "error", REFUSED[result.status]);
}

export async function removeDomainAction(
  teamspaceId: string,
): Promise<DomainAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = ID.safeParse(teamspaceId);
  if (!parsed.success) return invalid;
  const { status } = await removePublicDomain(actor, parsed.data);
  return status === "removed"
    ? { tone: "info", message: "Domain entfernt.", domain: null }
    : { tone: "error", message: GONE };
}

export async function checkDomainAction(
  teamspaceId: string,
): Promise<DomainAnswer> {
  const actor = await currentActor();
  if (!actor) return signedOut;
  const parsed = ID.safeParse(teamspaceId);
  if (!parsed.success) return invalid;
  const result = await checkPublicDomain(actor, parsed.data);
  if (result.status === "limited") {
    const wait =
      result.retryAfter === 1 ? "1 Sekunde" : `${result.retryAfter} Sekunden`;
    return {
      tone: "error",
      message: `Zu viele Prüfungen. Versuche es in ${wait} erneut.`,
    };
  }
  if (result.status !== "ok") return answer(actor, parsed.data, "error", GONE);
  const { lookup, domain } = result;
  const said = (tone: DomainAnswer["tone"], message: string): DomainAnswer => ({
    tone,
    message,
    domain,
  });
  if (!domain) return said("error", "Die Domain ist nicht mehr eingetragen.");
  if (lookup === "unknown") {
    return said(
      "error",
      "Der Nameserver antwortet nicht. Versuche es später erneut.",
    );
  }
  if (lookup === "absent") {
    return said(
      "info",
      "Der TXT-Eintrag ist noch nicht zu finden. Bis er überall ankommt, kann es etwas dauern.",
    );
  }
  return domain.state === "verified"
    ? said("info", "Bestätigt.")
    : said("error", TAKEN);
}
