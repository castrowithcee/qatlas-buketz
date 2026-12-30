import type { Actor } from "@/lib/auth/actor";
import type { NumberFormat } from "@/lib/bases/fields";
import { UUID } from "@/lib/bases/shared";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { withActingAccount } from "@/lib/db";
import type { BaseFieldType } from "@/lib/fields/value";
import { readPublic } from "@/lib/shares/public-access";
import { knownSymbol } from "@/lib/symbols/library";
import { readAppAddress } from "./address-rules";
import type { AppOption } from "./entries";
import type { AppBlock, AppPage, BlockColors } from "./format";

/**
 * Apps for whoever uses them, without a word about their base. The database judges the access anew on every call and
 * tells no more than it opens, see app.open_app. Nothing here adds to that or takes away from it.
 */

type Look = {
  id: string;
  name: string;
  /** A name of the library of symbols. */
  icon: string | null;
  /** #rrggbb. */
  color: string | null;
  /** Whether the actor may change the fields that are marked as editable, send forms and press buttons. */
  canEdit: boolean;
};
export type GrantedApp = Look;

/** Sort key of the last app of a page: lower-cased name, then id. */
export type GrantedAppCursor = { name: string; id: string };

/**
 * The apps of a workspace that the actor has access to, of its own or through a group, by name. Not those that it
 * only finds in a base. Null when the workspace does not exist for the actor, empty for a token restricted to places.
 */
export function listGrantedApps(
  actor: Actor,
  workspaceId: string,
  { limit, after }: { limit: number; after: GrantedAppCursor | null },
): Promise<{ items: GrantedApp[]; next: GrantedAppCursor | null } | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ member: boolean }>(
      "SELECT app.is_workspace_member($1) AS member",
      [workspaceId],
    );
    if (!member.rows[0]!.member) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Look & { sortName: string }>(
      `SELECT a.id, a.name, a.icon, a.color, a.can_edit AS "canEdit", lower(a.name) AS "sortName"
         FROM app.granted_apps($1) a
        WHERE $2::text IS NULL OR (lower(a.name), a.id) > ($2::text, $3::uuid)
        ORDER BY lower(a.name), a.id LIMIT $4`,
      [workspaceId, after?.name ?? null, after?.id ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(({ id, name, icon, color, canEdit }) => ({
        id,
        name,
        icon: knownSymbol(icon),
        color,
        canEdit,
      })),
      next:
        last && rows.length > limit
          ? { name: last.sortName, id: last.id }
          : null,
    };
  });
}

type Block<T extends AppBlock["type"]> = Extract<AppBlock, { type: T }>;
export type FormField = {
  fieldId: string;
  /** The label of the form, or the name of the field without one. */
  name: string;
  type: BaseFieldType;
  /** By the form, or by the table when nothing else fills the field. */
  required?: boolean;
  /** Only of a link: whether it takes several entries. */
  multiple?: boolean;
  /** Of a number that is no plain one. */
  format?: NumberFormat;
  /** Of a select those that can be chosen. */
  options?: AppOption[];
};
type Frame = Pick<AppBlock, "id" | "x" | "y" | "w" | "h" | "background"> &
  BlockColors;
/** As in the document of the app, without all that only the server applies or knows. */
export type OpenAppBlock = Frame &
  (
    | Pick<Block<"text">, "type" | "text" | "heading">
    /** editable only when the actor may. */
    | Pick<Block<"field">, "type" | "fieldId" | "large" | "editable">
    | Pick<Block<"linked">, "type" | "fieldId">
    | (Pick<Block<"form">, "type" | "title" | "thanks"> & {
        fields: FormField[];
        /** Nobody can send it right now, because its table demands something that the form does not ask for. */
        closed?: boolean;
      })
    | Pick<Block<"button">, "type" | "label" | "color">
    | (Pick<Block<"view">, "type" | "editable"> & {
        name: string;
        presentation: BaseViewPresentation;
        /** Of the fields that it shows alone. These are in fields, the name of an entry first, but not those of a chart. */
        options: Omit<BaseViewOptions, "filter" | "group" | "fields"> & {
          fields: string[];
          group?: BaseViewOptions["group"];
        };
      })
  );
export type OpenAppPage = Pick<AppPage, "id" | "name" | "symbol" | "kind"> & {
  /** Of a list. */
  subtitleFieldId?: string;
  blocks: OpenAppBlock[];
};
export type OpenAppField = {
  name: string;
  type: BaseFieldType;
  /** Of a lookup and a formula: what its values read as. Missing when the actor learns nothing of it. */
  valueType?: BaseFieldType;
  /** Of numbers that are no plain ones, also those that a lookup or a formula comes to. */
  format?: NumberFormat;
  /** Those that can be chosen, only of a field that the actor can change somewhere in the app. */
  options?: AppOption[];
};
export type OpenApp = Look & {
  workspaceId: string;
  /** IANA name of the time zone in which the days of its base begin. */
  timeZone: string;
  pages: OpenAppPage[];
  /** By their id those that pages and blocks show, but not what is only in a form. */
  fields: Record<string, OpenAppField>;
};

/**
 * The app at an address, which is a name that it has or had or its id, with the address that counts now. Null just the
 * same when there is none and when the actor may not open it.
 */
export async function findApp(
  actor: Actor,
  asked: string,
): Promise<{ id: string; address: string } | null> {
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ id: string; address: string }>(
      "SELECT id, address FROM app.find_app($1)",
      [asked],
    ),
  );
  return rows[0] ?? null;
}

/**
 * The published app as the actor may use it. Who has access gets what is held back for that access too, who manages
 * the base everything, and who only sees the base what is there for everybody. Null for all others, and just the
 * same when the app is unknown, deleted, not published or taken away.
 */
export function openApp(actor: Actor, appId: string): Promise<OpenApp | null> {
  if (!UUID.test(appId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ app: OpenApp | null }>(
      "SELECT app.open_app($1) AS app",
      [appId],
    );
    const app = rows[0]!.app;
    return app && { ...app, icon: knownSymbol(app.icon) };
  });
}

/** Whether openPublicApp finds something at the address. */
export async function isAppPublic(address: string): Promise<boolean> {
  const { rows } = await readPublic((client) =>
    client.query<{ isPublic: boolean }>(
      'SELECT app.open_app_public($1) IS NOT NULL AS "isPublic"',
      [address],
    ),
  );
  return rows[0]!.isPublic;
}

/** Nobody changes anything here, and nothing tells of the workspace. */
export type PublicApp = Omit<OpenApp, "workspaceId" | "canEdit"> & {
  /** The one that counts now, as in findApp. */
  address: string;
};

/**
 * The app at an address as everybody gets it without an account. Null for every address that shows nobody anything,
 * whatever the reason. Its entries come from the functions that take WITHOUT_ACCOUNT.
 */
export async function openPublicApp(asked: string): Promise<PublicApp | null> {
  const address = readAppAddress(asked);
  if (!address) return null;
  const { rows } = await readPublic((client) =>
    client.query<{ app: PublicApp | null }>(
      "SELECT app.open_app_public($1) AS app",
      [address],
    ),
  );
  const app = rows[0]!.app;
  return app && { ...app, icon: knownSymbol(app.icon) };
}
