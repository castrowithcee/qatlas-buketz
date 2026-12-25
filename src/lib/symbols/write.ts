import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { changingBase } from "@/lib/bases/shared";
import { lockEditable as lockEditableBoard } from "@/lib/boards/content-write";
import { isScanEnabled } from "@/lib/clamav";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { detectContentType, SNIFFED_BYTES } from "@/lib/files/rules";
import { enqueue } from "@/lib/jobs";
import { lockWritable } from "@/lib/pages";
import {
  clientHasPlacePermission,
  clientWorkspaceAdministrationDenied,
} from "@/lib/permissions";
import { setProjectColor } from "@/lib/projects/color";
import { recordChange } from "@/lib/sync";
import { isSymbolName } from "./library";
import { selectState, UUID } from "./read";
import {
  isSymbolImageType,
  nearestPaletteColor,
  normalizeSymbolColor,
  SYMBOL_IMAGE_MAX_BYTES,
  type SymbolImageType,
  type SymbolState,
  type SymbolTarget,
} from "./rules";
import { SYMBOL_SCAN_JOB, type SymbolScanJob } from "./scan";

/** Choosing symbols. Whoever may rename the object may do it, and is refused for the same reasons. */

export type SymbolRefusal =
  /** totp_required: only for a workspace. archived: only for a board. restricted, locked: only for a page or base. */
  | {
      status:
        | "not_found"
        | "forbidden"
        | "totp_required"
        | "archived"
        | "restricted"
        | "locked";
    }
  | VersionConflict;

type Access =
  | { status: "ok"; workspaceId: string; placeId: string | null }
  | Exclude<SymbolRefusal, VersionConflict>;

async function checkAccess(
  client: PoolClient,
  actor: Actor,
  { kind, id }: SymbolTarget,
): Promise<Access> {
  if (!UUID.test(id)) return { status: "not_found" };
  if (kind === "page") return lockWritable(client, id);
  if (kind === "board") return lockEditableBoard(client, id);
  if (kind === "workspace") {
    const denied = await clientWorkspaceAdministrationDenied(
      client,
      actor,
      id,
      "places.manage",
    );
    if (denied) return { status: denied };
    return actor.tokenId === undefined
      ? { status: "ok", workspaceId: id, placeId: null }
      : { status: "forbidden" };
  }
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, kind, id, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  if (!(await may("project.manage"))) return { status: "forbidden" };
  const { rows } = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM place WHERE id = $1`,
    [id],
  );
  return { status: "ok", workspaceId: rows[0]!.workspaceId, placeId: id };
}

/** Checks right and version, runs the change with the symbol locked and tells the others of it. */
function changeLocked<T extends { status: string }>(
  actor: Actor,
  target: SymbolTarget,
  version: number,
  change: (client: PoolClient, before: SymbolState) => Promise<T | null>,
  /** The change also concerns the object itself. */
  locksObject = false,
): Promise<{ status: "changed"; symbol: SymbolState } | SymbolRefusal | T> {
  return changingBase(actor, async (client) => {
    const access = await checkAccess(client, actor, target);
    if (access.status !== "ok") return access;
    const { kind, id } = target;
    const { workspaceId, placeId } = access;
    // In front of the symbol, as in changeProject.
    if (locksObject) {
      await client.query(`SELECT 1 FROM ${kind} WHERE id = $1 FOR UPDATE`, [
        id,
      ]);
    }
    const only = (wanted: SymbolTarget["kind"]) =>
      kind === wanted ? id : null;
    // Without anything chosen it counts as version 0, like none at all.
    await client.query(
      `INSERT INTO symbol (workspace_id, project_id, teamspace_id, base_id, page_id, board_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid) ON CONFLICT (id) DO NOTHING`,
      [
        workspaceId,
        only("project"),
        only("teamspace"),
        only("base"),
        only("page"),
        only("board"),
      ],
    );
    const conflict = await lockVersion(client, "symbol", id, version);
    if (conflict) return conflict;
    const refused = await change(client, (await selectState(client, id))!);
    if (refused) return refused;
    const symbol = (await selectState(client, id))!;
    if (symbol.version !== version) {
      await recordChange(client, {
        workspaceId,
        projectId: placeId,
        objectType: "symbol",
        objectId: symbol.id,
        kind: "upsert",
        version: symbol.version,
      });
    }
    return { status: "changed" as const, symbol };
  });
}

export type SymbolChange = {
  /** The version the change is based on, 0 while nothing was chosen. */
  version: number;
  /** Null for none. An icon also ends that the image is shown, unless showsImage says otherwise. */
  icon?: string | null;
  /** #rrggbb, null for none. */
  color?: string | null;
  /** Whether the image is shown instead of the icon. It stays when it is not. */
  showsImage?: boolean;
};

export type ChangeSymbolResult =
  | { status: "changed"; symbol: SymbolState }
  | { status: "unknown_icon" | "invalid_color" | "no_image" }
  | SymbolRefusal;

export async function changeSymbol(
  actor: Actor,
  target: SymbolTarget,
  change: SymbolChange,
): Promise<ChangeSymbolResult> {
  const { version, icon } = change;
  if (icon != null && !isSymbolName(icon)) return { status: "unknown_icon" };
  // Undefined: the color stays.
  const color = change.color && normalizeSymbolColor(change.color);
  if (color === "" || (change.color && color === null)) {
    return { status: "invalid_color" };
  }
  const showsImage = change.showsImage ?? (icon ? false : undefined);
  const changesProject = target.kind === "project" && color !== undefined;
  return changeLocked<{ status: "no_image" }>(
    actor,
    target,
    version,
    async (client, { image, pendingImage }) => {
      if (showsImage && !image && pendingImage?.state !== "pending") {
        return { status: "no_image" };
      }
      await client.query(
        `UPDATE symbol
            SET icon = CASE WHEN $2::boolean THEN $3::text ELSE icon END,
                color = CASE WHEN $4::boolean THEN $5::text ELSE color END,
                shows_image = COALESCE($6::boolean AND image_id IS NOT NULL, shows_image),
                shows_pending = COALESCE($6::boolean AND pending_image_id IS NOT NULL AND NOT $7::boolean, shows_pending),
                pending_image_id = CASE WHEN NOT $7::boolean THEN pending_image_id END
          WHERE id = $1`,
        [
          target.id,
          icon !== undefined,
          icon ?? null,
          color !== undefined,
          color ?? null,
          showsImage ?? null,
          // Whoever sent it has learned of the finding by now.
          pendingImage?.state === "blocked",
        ],
      );
      if (changesProject) {
        await setProjectColor(
          client,
          target.id,
          color ? nearestPaletteColor(color) : null,
        );
      }
      return null;
    },
    changesProject,
  );
}

/** The type of an image that a symbol can be, by its content alone. */
export function detectSymbolImage(content: Uint8Array): SymbolImageType | null {
  const type = detectContentType(content.subarray(0, SNIFFED_BYTES));
  return isSymbolImageType(type) ? type : null;
}

export type SetSymbolImageResult =
  | { status: "changed"; symbol: SymbolState }
  | { status: "too_large" | "unsupported_type" }
  | SymbolRefusal;

/**
 * Keeps the image for the object and shows it as soon as the virus scan has released it, at once when
 * the scan is turned off. Until then everything stays as it is for everybody. The one before is gone
 * with that.
 */
export async function setSymbolImage(
  actor: Actor,
  target: SymbolTarget,
  { version, content }: { version: number; content: Uint8Array },
): Promise<SetSymbolImageResult> {
  if (content.byteLength > SYMBOL_IMAGE_MAX_BYTES) {
    return { status: "too_large" };
  }
  const contentType = detectSymbolImage(content);
  if (!contentType) return { status: "unsupported_type" };
  const isPending = isScanEnabled();
  return changeLocked<never>(actor, target, version, async (client) => {
    const imageId = randomUUID();
    await client.query(
      `INSERT INTO symbol_image
         (id, symbol_id, content_type, size, sha256, content, scan_state, created_by)
       VALUES ($1, $2, $3, $4, $5, decode($6, 'base64'), $7, $8)`,
      [
        imageId,
        target.id,
        contentType,
        content.byteLength,
        createHash("sha256").update(content).digest("hex"),
        Buffer.from(content).toString("base64"),
        isPending ? "pending" : "unscanned",
        actor.accountId,
      ],
    );
    await client.query(
      isPending
        ? "UPDATE symbol SET pending_image_id = $2, shows_pending = true WHERE id = $1"
        : `UPDATE symbol SET image_id = $2, shows_image = true,
                             pending_image_id = NULL, shows_pending = false WHERE id = $1`,
      [target.id, imageId],
    );
    if (isPending) {
      const job: SymbolScanJob = { imageId };
      await enqueue(SYMBOL_SCAN_JOB, job, { client });
    }
    return null;
  });
}

export type RemoveSymbolImageResult =
  { status: "changed"; symbol: SymbolState } | SymbolRefusal;

/** Removes the image and one that still waits. The icon shows again. */
export const removeSymbolImage = (
  actor: Actor,
  target: SymbolTarget,
  version: number,
): Promise<RemoveSymbolImageResult> =>
  changeLocked<never>(actor, target, version, async (client) => {
    await client.query(
      `UPDATE symbol SET image_id = NULL, shows_image = false,
                         pending_image_id = NULL, shows_pending = false WHERE id = $1`,
      [target.id],
    );
    return null;
  });

/**
 * Gives a symbol that was read elsewhere to an object that was just created, within its transaction.
 * What a symbol cannot be stays out, the object comes without it.
 */
export async function addSymbol(
  actor: Actor,
  target: SymbolTarget,
  {
    icon,
    color,
    showsImage,
  }: Pick<SymbolState, "icon" | "color" | "showsImage">,
  image: Uint8Array | null,
): Promise<void> {
  let version = 0;
  if (image) {
    const set = await setSymbolImage(actor, target, {
      version,
      content: image,
    });
    if (set.status === "changed") version = set.symbol.version;
  }
  await changeSymbol(actor, target, {
    version,
    icon: icon !== null && isSymbolName(icon) ? icon : null,
    color,
    showsImage: version > 0 && showsImage,
  });
}
