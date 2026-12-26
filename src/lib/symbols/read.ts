import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { knownSymbol } from "./library";
import type {
  PageSymbol,
  ShownSymbol,
  ShownSymbols,
  SymbolState,
  SymbolTarget,
} from "./rules";

/**
 * Symbols as somebody reads them. Row level security shows each one exactly to those who see the
 * object it belongs to. Only getSymbolImage reads the content of an image.
 */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATE = `s.id,
       CASE WHEN s.project_id IS NOT NULL THEN 'project' WHEN s.teamspace_id IS NOT NULL THEN 'teamspace'
            WHEN s.base_id IS NOT NULL THEN 'base' WHEN s.page_id IS NOT NULL THEN 'page'
            WHEN s.board_id IS NOT NULL THEN 'board'
            ELSE 'workspace' END AS kind,
       s.icon, s.color, s.shows_image AS "showsImage",
       CASE WHEN i.id IS NOT NULL THEN json_build_object(
         'id', i.id, 'contentType', i.content_type, 'size', i.size) END AS image,
       CASE WHEN w.id IS NOT NULL THEN json_strip_nulls(json_build_object(
         'state', w.scan_state, 'threat', w.threat)) END AS "pendingImage",
       s.version
  FROM symbol s
  LEFT JOIN symbol_image i ON i.id = s.image_id
  LEFT JOIN symbol_image w ON w.id = s.pending_image_id`;

const known = (state: SymbolState): SymbolState => ({
  ...state,
  icon: knownSymbol(state.icon),
});

/** Null for an object without a symbol, whether the actor sees it or not. */
export async function selectState(
  client: PoolClient,
  id: string,
): Promise<SymbolState | null> {
  const { rows } = await client.query<SymbolState>(
    `SELECT ${STATE} WHERE s.id = $1`,
    [id],
  );
  return rows[0] ? known(rows[0]) : null;
}

const isMember = async (client: PoolClient, workspaceId: string) => {
  const { rows } = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  return rows[0]!.member;
};

/** What was chosen for the object; null when it does not exist for the actor. */
export function getSymbol(
  actor: Actor,
  { kind, id }: SymbolTarget,
): Promise<SymbolState | null> {
  if (!UUID.test(id)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    // An instance admin reads every workspace row, hence the membership.
    const isSeen =
      kind === "workspace"
        ? await isMember(client, id)
        : (await client.query(`SELECT 1 FROM ${kind} WHERE id = $1`, [id])).rows
            .length > 0;
    if (!isSeen) return null;
    return (
      (await selectState(client, id)) ?? {
        kind,
        id: id.toLowerCase(),
        icon: null,
        color: null,
        showsImage: false,
        image: null,
        pendingImage: null,
        version: 0,
      }
    );
  });
}

export type SymbolPage = {
  items: SymbolState[];
  /** The id after which the next page starts; null on the last page. */
  next: string | null;
};

/**
 * The symbols of a workspace that the actor sees, those of its pages and boards included, by the id of the
 * object. Null when the workspace does not exist for the actor.
 */
export function listSymbolsPage(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
): Promise<SymbolPage | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<SymbolState>(
      `SELECT ${STATE}
        WHERE s.workspace_id = $1 AND ($2::uuid IS NULL OR s.id > $2::uuid)
          AND (s.icon IS NOT NULL OR s.color IS NOT NULL OR s.image_id IS NOT NULL)
        ORDER BY s.id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit).map(known);
    return {
      items,
      next: rows.length > input.limit ? items.at(-1)!.id : null,
    };
  });
}

type ShownRow = ShownSymbol & { id: string };

const byId = (rows: ShownRow[]): ShownSymbols =>
  Object.fromEntries(
    rows.flatMap(({ id, icon, ...shown }) => {
      const symbol = { ...shown, icon: knownSymbol(icon) };
      return Object.values(symbol).some((value) => value !== null)
        ? [[id, symbol]]
        : [];
    }),
  );

const SHOWN = `s.icon, s.color, CASE WHEN s.shows_image THEN s.image_id END AS "imageId"`;

/** The symbol of the page, or board, whose id is `page`, as a value of a query. Read it with pageSymbol. */
export const pageSymbolSql = (page: string) =>
  `(SELECT json_build_object('icon', s.icon, 'color', s.color,
                             'imageId', CASE WHEN s.shows_image THEN s.image_id END)
      FROM symbol s WHERE s.id = ${page})`;

/** Null for none, and for one that shows nothing. */
export function pageSymbol(read: PageSymbol | null): PageSymbol | null {
  if (!read) return null;
  const { color, imageId } = read;
  const icon = knownSymbol(read.icon);
  return icon || color || imageId ? { icon, color, imageId } : null;
}

/**
 * The symbols of all workspaces, projects, teamspaces and bases that the actor sees, and the colors
 * of its projects. One query for everything around the pages of the app.
 */
export function listPlaceSymbols(actor: Actor): Promise<ShownSymbols> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<ShownRow>(
      `SELECT COALESCE(s.id, p.id) AS id, ${SHOWN}, p.color AS "paletteColor"
         FROM (SELECT * FROM symbol WHERE page_id IS NULL AND board_id IS NULL) s
         FULL JOIN (SELECT id, color FROM project WHERE color IS NOT NULL) p ON p.id = s.id`,
    );
    return byId(rows);
  });
}

/** The symbols of these pages, or of other objects, as far as the acting account sees them. */
export async function selectShownSymbols(
  client: PoolClient,
  ids: readonly string[],
): Promise<ShownSymbols> {
  const wanted = ids.filter((id) => UUID.test(id));
  if (wanted.length === 0) return {};
  const { rows } = await client.query<ShownRow>(
    `SELECT s.id, ${SHOWN}, NULL AS "paletteColor"
       FROM symbol s WHERE s.id = ANY ($1::uuid[])`,
    [wanted],
  );
  return byId(rows);
}

/** The same without the color of a project, for what pages and places have in common. */
export async function selectSymbolsOf(
  client: PoolClient,
  ids: readonly string[],
): Promise<(id: string) => PageSymbol | null> {
  const shown = await selectShownSymbols(client, ids);
  return (id) => pageSymbol(shown[id] ?? null);
}

export const readSymbolsOf = (actor: Actor, ids: readonly string[]) =>
  withActingAccount(actor, (client) => selectSymbolsOf(client, ids));

export const readShownSymbols = (
  actor: Actor,
  ids: readonly string[],
): Promise<ShownSymbols> =>
  withActingAccount(actor, (client) => selectShownSymbols(client, ids));

export type SymbolImage = { contentType: string; content: Buffer };

/** An image that others see as well; null when it is none, is gone or belongs to something hidden. */
export async function getSymbolImage(
  actor: Actor,
  imageId: string,
): Promise<SymbolImage | null> {
  if (!UUID.test(imageId)) return null;
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<SymbolImage>(
      `SELECT i.content_type AS "contentType", i.content
         FROM symbol_image i JOIN symbol s ON s.image_id = i.id
        WHERE i.id = $1`,
      [imageId],
    ),
  );
  return rows[0] ?? null;
}
