"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import {
  changeAppAccess,
  changeAppBotProtection,
  changeBaseApp,
  changePublicAppEditLinks,
  changePublicAppLimits,
  endAppAccess,
  endPublicApp,
  getAppAccessChoices,
  getAppBotProtection,
  getBaseApp,
  getPublicAppState,
  giveAppAccess,
  listAppGrants,
  makeAppPublic,
  prepareAppGuest,
  previewPublicApp,
  type AppGrant,
  type AppGrantHolder,
  type ChangeAppBotProtectionResult,
  type ChangeBaseAppResult,
  type ChangePublicAppEditLinksResult,
  type ChangePublicAppLimitsResult,
  type GetAppBotProtectionResult,
  type GetPublicAppStateResult,
  type GiveAppAccessResult,
  type MakeAppPublicResult,
  type PrepareAppGuestResult,
  type PublicAppPreview,
} from "@/lib/apps";
import {
  APP_ADDRESS_MAX_LENGTH,
  APP_ADDRESS_MIN_LENGTH,
} from "@/lib/apps/address-rules";
import { APP_LEVELS } from "@/lib/apps/levels";
import {
  EDIT_DAYS_BOUNDS,
  PUBLIC_APP_LIMIT_BOUNDS,
} from "@/lib/apps/public-limits";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { getBase } from "@/lib/bases";
import { INVITATION_DAYS } from "@/lib/invitations";
import { checkPeople } from "@/lib/people";
import { tooManyInvitations } from "@/lib/rate-limit/wait";
import { holderName } from "../ending-shares";
import { readHolder } from "../holder-choice";
import {
  AMBIGUOUS_GROUP,
  INVITE_REFUSED,
  UNKNOWN_CHOICE,
  UNKNOWN_GROUP_NAME,
} from "../invite-text";
import type { SharingAnswer } from "../share-parts";

// Who has access to an app, for its sheet. The operations check every right themselves.

export type AppAccessList = {
  /** The name in its address, null while its id stands there. */
  address: string | null;
  /** Whether the sign-in there shows name, icon and color to everybody. */
  showsAtSignIn: boolean;
  /** Of the app, which a change of these two is based on. */
  version: number;
  grants: AppGrant[];
  /** Whether there are more than were asked for. */
  hasMore: boolean;
  isPublished: boolean;
  /** Of the base: access can only be taken away. */
  isArchived: boolean;
  /** False over a personal base. */
  takesGroups: boolean;
  /** The groups without access. */
  groups: { id: string; name: string }[];
  canInvite: boolean;
  /**
   * Whether everybody opens the app without an account, how much they send and whether they change that again, and why
   * that cannot be or rests.
   */
  opening: Pick<
    Extract<GetPublicAppStateResult, { status: "ok" }>,
    "isPublic" | "refused" | "limits" | "editLinks"
  >;
  /** What protects its forms and its sign-in, by its own choice or that of the workspace. */
  bots: Omit<Extract<GetAppBotProtectionResult, { status: "ok" }>, "status">;
};
export type AppAccessAnswer = SharingAnswer<AppAccessList>;

const APP_GONE =
  "Diese App gibt es hier nicht mehr, oder du darfst ihren Zugang nicht mehr verwalten.";
const ARCHIVED =
  "Die Base ist archiviert. Zugänge lassen sich nur noch entziehen.";
const INVALID = "Die Anfrage ist unvollständig. Lade die Seite neu.";

const APP = z.object({
  baseId: z.guid(),
  appId: z.guid(),
  /** How much of the list the sheet shows. */
  limit: z.int().min(1).max(10_000),
});
type App = z.infer<typeof APP>;

async function read(actor: Actor, app: App): Promise<AppAccessList | null> {
  const { baseId, appId, limit } = app;
  const [base, details, grants, choices, opening, bots] = await Promise.all([
    getBase(actor, baseId),
    getBaseApp(actor, baseId, appId),
    listAppGrants(actor, baseId, appId, { limit, after: null }),
    getAppAccessChoices(actor, baseId, appId),
    getPublicAppState(actor, baseId, appId),
    getAppBotProtection(actor, baseId, appId),
  ]);
  if (
    !base ||
    !details?.management ||
    grants.status !== "ok" ||
    choices.status !== "ok" ||
    opening.status !== "ok" ||
    bots.status !== "ok"
  )
    return null;
  const { address, management } = details;
  return {
    address,
    showsAtSignIn: management.showsAtSignIn,
    version: management.version,
    grants: grants.items,
    hasMore: grants.next !== null,
    isPublished: details.publishedAt !== null,
    isArchived: base.archived,
    takesGroups: choices.takesGroups,
    groups: choices.groups.map(({ id, name }) => ({ id, name })),
    canInvite: choices.canInvite,
    opening: {
      isPublic: opening.isPublic,
      refused: opening.refused,
      limits: opening.limits,
      editLinks: opening.editLinks,
    },
    bots: {
      protection: bots.protection,
      alwaysAtSignIn: bots.alwaysAtSignIn,
      workspace: bots.workspace,
    },
  };
}

/** Runs the work for a signed-in person with a valid input, and answers with the list as it is afterwards. */
async function answer<Input extends App>(
  schema: z.ZodType<Input>,
  input: Input,
  work: (actor: Actor, input: Input) => Promise<SharingAnswer<never>>,
): Promise<AppAccessAnswer> {
  const actor = await getSessionActor(await headers());
  if (!actor) {
    return { tone: "error", message: INVITE_REFUSED.unauthenticated };
  }
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { tone: "error", message: INVALID };
  const { tone, message } = await work(actor, parsed.data);
  const list = await read(actor, parsed.data);
  return list
    ? { tone, message, list }
    : { tone: "error", message: APP_GONE, list };
}
const refused = (message: string) => ({ tone: "error" as const, message });
const done = (message: string) => ({ tone: "info" as const, message });

export async function loadAppAccessAction(
  input: App,
): Promise<AppAccessAnswer> {
  return answer(APP, input, async () => done(""));
}

const REFUSED: Record<
  Exclude<
    (GiveAppAccessResult | PrepareAppGuestResult)["status"],
    "granted" | "prepared" | "limited"
  >,
  string
> = {
  ...INVITE_REFUSED,
  not_found: APP_GONE,
  forbidden: APP_GONE,
  archived: ARCHIVED,
  already_granted: "Hier besteht schon ein Zugang. Ändere ihn in der Liste.",
  unknown_group: "Diese Gruppe gibt es nicht mehr.",
  takes_no_groups:
    "Über einer persönlichen Base geht das nur mit einzelnen Personen.",
};

const GIVE = APP.extend({
  /** Who was chosen, see HolderChoice. As text an address or the name of a group. */
  who: z.string().max(500),
  level: z.enum(APP_LEVELS),
});

/** Gives access to the group or person that was chosen, or to whoever has the address, who is invited if nobody has it. */
export async function giveAppAccessAction(
  input: z.infer<typeof GIVE>,
): Promise<AppAccessAnswer> {
  return answer(GIVE, input, async (actor, { baseId, appId, level, ...is }) => {
    const chosen = readHolder(is.who);
    const who = chosen.kind === "typed" ? chosen.text : "";
    const choices = await getAppAccessChoices(actor, baseId, appId);
    if (choices.status !== "ok") return refused(APP_GONE);
    const [group, another] = choices.groups.filter(({ id, name }) =>
      chosen.kind === "group"
        ? id === chosen.id
        : who !== "" && name.toLowerCase() === who.toLowerCase(),
    );
    // Names are not unique, and the wrong group must not get access.
    if (another) return refused(AMBIGUOUS_GROUP);
    let holder: AppGrantHolder;
    if (group) {
      holder = { groupId: group.id };
    } else if (chosen.kind === "group") {
      return refused(UNKNOWN_CHOICE);
    } else if (chosen.kind === "user") {
      // Only whom a search finds: otherwise an id would tell a name.
      const scope = { kind: "app_access" as const, baseId, appId };
      const [person] = await checkPeople(actor, scope, [chosen.id]);
      if (!person) return refused(UNKNOWN_CHOICE);
      holder = { accountId: person.id };
    } else if (!who.includes("@")) {
      return refused(
        choices.groups.length > 0 ? UNKNOWN_GROUP_NAME : REFUSED.invalid_email,
      );
    } else {
      const prepared = await prepareAppGuest(
        await headers(),
        actor,
        baseId,
        appId,
        { email: who },
      );
      if (prepared.status === "limited") {
        return refused(tooManyInvitations(prepared.retryAfter));
      }
      if (prepared.status !== "prepared") {
        return refused(REFUSED[prepared.status]);
      }
      holder = { guest: prepared.guest };
    }
    const given = await giveAppAccess(actor, baseId, appId, { holder, level });
    if (given.status !== "granted") return refused(REFUSED[given.status]);
    refresh();
    const { grant } = given;
    const name = holderName(grant);
    if (grant.holder.kind === "group") {
      return done(`Die Gruppe „${name}“ hat jetzt Zugang.`);
    }
    if (grant.holder.kind === "account") {
      return done(`${name} hat jetzt Zugang.`);
    }
    const wasInvited =
      "guest" in holder &&
      "previous" in holder.guest &&
      holder.guest.previous?.open;
    return done(
      wasInvited
        ? `${name} ist schon eingeladen und hat Zugang, sobald die Einladung angenommen ist.`
        : `Einladung an ${name} verschickt. Der Link gilt ${INVITATION_DAYS} Tage.`,
    );
  });
}

const ADDRESS = APP.extend({
  version: z.int().positive(),
  /** Empty for none. Missing, like the other one, when it stays. */
  address: z.string().max(200).optional(),
  showsAtSignIn: z.boolean().optional(),
});
const ADDRESS_REFUSED: Partial<Record<ChangeBaseAppResult["status"], string>> =
  {
    invalid_address: `Ein Kurzname hat ${APP_ADDRESS_MIN_LENGTH} bis ${APP_ADDRESS_MAX_LENGTH} Zeichen: a bis z, Ziffern und einzelne Bindestriche dazwischen.`,
    reserved_address:
      "Diesen Kurznamen braucht Qatlas One selbst. Wähle einen anderen.",
    address_taken:
      "Dieser Kurzname ist schon vergeben oder war es einmal. Wähle einen anderen.",
    archived: "Die Base ist archiviert. Die Adresse lässt sich nicht ändern.",
    version_conflict:
      "Die App wurde inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
  };

/** Changes under which name the app is reached, or what its sign-in shows there. */
export async function changeAppAddressAction(
  input: z.infer<typeof ADDRESS>,
): Promise<AppAccessAnswer> {
  return answer(ADDRESS, input, async (actor, change) => {
    const { baseId, appId, version, address, showsAtSignIn } = change;
    const { status } = await changeBaseApp(actor, baseId, appId, {
      version,
      address: address === undefined ? undefined : address.trim() || null,
      showsAtSignIn,
    });
    if (status !== "changed")
      return refused(ADDRESS_REFUSED[status] ?? APP_GONE);
    refresh();
    return done(
      address === undefined ? "Anmeldeseite geändert." : "Adresse gespeichert.",
    );
  });
}

const GRANT = APP.extend({
  grantId: z.guid(),
  version: z.int().positive(),
});
const CHANGE = GRANT.extend({ level: z.enum(APP_LEVELS) });
const NOT_CHANGED = {
  // Also when the app itself is gone, which the list then tells.
  not_found: "Diesen Zugang gibt es nicht mehr.",
  forbidden: APP_GONE,
  archived: ARCHIVED,
  version_conflict:
    "Der Zugang wurde inzwischen geändert. Du siehst den aktuellen Stand. Versuche es bei Bedarf erneut.",
};

export async function changeAppAccessAction(
  input: z.infer<typeof CHANGE>,
): Promise<AppAccessAnswer> {
  return answer(CHANGE, input, async (actor, change) => {
    const { baseId, appId, grantId } = change;
    const { status } = await changeAppAccess(
      actor,
      baseId,
      appId,
      grantId,
      change,
    );
    if (status !== "changed") return refused(NOT_CHANGED[status]);
    refresh();
    return done("Zugang geändert.");
  });
}

export async function endAppAccessAction(
  input: z.infer<typeof GRANT>,
): Promise<AppAccessAnswer> {
  return answer(GRANT, input, async (actor, grant) => {
    const { baseId, appId, grantId, version } = grant;
    const { status } = await endAppAccess(
      actor,
      baseId,
      appId,
      grantId,
      version,
    );
    if (status !== "ended") return refused(NOT_CHANGED[status]);
    refresh();
    return done("Zugriff entzogen.");
  });
}

const NOT_PUBLIC: Record<
  Exclude<MakeAppPublicResult["status"], "public" | "changed">,
  string
> = {
  not_found: APP_GONE,
  forbidden: APP_GONE,
  personal_area: "Eine App über einer persönlichen Base ist nie öffentlich.",
  archived: "Die Base ist archiviert. Die App wird nicht öffentlich.",
  unpublished: "Die App ist noch nicht veröffentlicht.",
  switched_off:
    "Der Owner hat öffentliche Apps für diesen Workspace abgeschaltet.",
  already_public: "Die App ist inzwischen schon öffentlich.",
};
type PublicAppAnswer = AppAccessAnswer & { preview?: PublicAppPreview };

/** What everybody would read without an account. Nothing changes. */
export async function previewPublicAppAction(
  input: App,
): Promise<PublicAppAnswer> {
  let preview: PublicAppPreview | undefined;
  const said = await answer(APP, input, async (actor, { baseId, appId }) => {
    const found = await previewPublicApp(actor, baseId, appId);
    if (found.status !== "ok") return refused(NOT_PUBLIC[found.status]);
    preview = found.preview;
    return done("");
  });
  return { ...said, preview };
}

const PUBLISH = APP.extend({ token: z.string().max(100) });

/** Only what was seen: otherwise the answer brings what everybody would read now. */
export async function makeAppPublicAction(
  input: z.infer<typeof PUBLISH>,
): Promise<PublicAppAnswer> {
  let preview: PublicAppPreview | undefined;
  const said = await answer(PUBLISH, input, async (actor, seen) => {
    const { baseId, appId, token } = seen;
    const made = await makeAppPublic(actor, baseId, appId, { token });
    if (made.status === "changed") {
      preview = made.preview;
      return refused(
        "Seit der Vorschau hat sich etwas geändert. Die App ist noch nicht öffentlich. Hier ist der neue Stand.",
      );
    }
    if (made.status !== "public") return refused(NOT_PUBLIC[made.status]);
    refresh();
    return done("Die App ist jetzt öffentlich.");
  });
  return { ...said, preview };
}

const within = ({ min, max }: { min: number; max: number }) =>
  z.int().min(min).max(max);
const LIMITS = APP.extend({
  dailyEntries: within(PUBLIC_APP_LIMIT_BOUNDS.dailyEntries),
  addressEntries: within(PUBLIC_APP_LIMIT_BOUNDS.addressEntries),
});
const NOT_LIMITED: Record<
  Exclude<ChangePublicAppLimitsResult["status"], "changed">,
  string
> = {
  not_found: APP_GONE,
  forbidden: APP_GONE,
  archived: "Die Base ist archiviert. Die Grenzen lassen sich nicht ändern.",
  not_public: "Die App ist nicht mehr öffentlich.",
  invalid_limit: INVALID,
};

/** How much is taken without an account. */
export async function changePublicLimitsAction(
  input: z.infer<typeof LIMITS>,
): Promise<AppAccessAnswer> {
  return answer(LIMITS, input, async (actor, change) => {
    const { baseId, appId, dailyEntries, addressEntries } = change;
    const { status } = await changePublicAppLimits(actor, baseId, appId, {
      dailyEntries,
      addressEntries,
    });
    if (status !== "changed") return refused(NOT_LIMITED[status]);
    return done("Grenzen gespeichert.");
  });
}

const EDIT_LINKS = APP.extend({
  isOn: z.boolean(),
  days: within(EDIT_DAYS_BOUNDS),
});
const NO_EDIT_LINKS: Record<
  Exclude<ChangePublicAppEditLinksResult["status"], "changed">,
  string
> = {
  not_found: APP_GONE,
  forbidden: APP_GONE,
  archived: "Die Base ist archiviert. Das lässt sich nicht ändern.",
  not_public: "Die App ist nicht mehr öffentlich.",
  invalid_days: INVALID,
};

/** Whether whoever sends a form without an account changes that again. */
export async function changePublicEditLinksAction(
  input: z.infer<typeof EDIT_LINKS>,
): Promise<AppAccessAnswer> {
  return answer(EDIT_LINKS, input, async (actor, change) => {
    const { baseId, appId, isOn, days } = change;
    const { status } = await changePublicAppEditLinks(actor, baseId, appId, {
      ...{ isOn, days },
    });
    if (status !== "changed") return refused(NO_EDIT_LINKS[status]);
    return done(
      isOn
        ? `Eigene Angaben lassen sich ${days === 1 ? "einen Tag" : `${days} Tage`} lang ändern.`
        : "Eigene Angaben lassen sich nicht mehr ändern.",
    );
  });
}

const BOTS = APP.extend({
  protection: z.enum(["workspace", "altcha", "turnstile"]),
  alwaysAtSignIn: z.boolean(),
});
const NOT_PROTECTED: Record<
  Exclude<ChangeAppBotProtectionResult["status"], "changed">,
  string
> = {
  not_found: APP_GONE,
  forbidden: APP_GONE,
  archived: "Die Base ist archiviert. Der Schutz lässt sich nicht ändern.",
  invalid: INVALID,
};

/** What protects the forms and the sign-in of the app against bots. */
export async function changeAppBotsAction(
  input: z.infer<typeof BOTS>,
): Promise<AppAccessAnswer> {
  return answer(BOTS, input, async (actor, change) => {
    const { baseId, appId, protection, alwaysAtSignIn } = change;
    const { status } = await changeAppBotProtection(actor, baseId, appId, {
      ...{ protection, alwaysAtSignIn },
    });
    if (status !== "changed") return refused(NOT_PROTECTED[status]);
    return done("Schutz vor Bots gespeichert.");
  });
}

export async function endPublicAppAction(input: App): Promise<AppAccessAnswer> {
  return answer(APP, input, async (actor, { baseId, appId }) => {
    const { status } = await endPublicApp(actor, baseId, appId);
    if (status !== "ended") return refused(APP_GONE);
    refresh();
    return done("Die App öffnen nur noch Eingeladene.");
  });
}
