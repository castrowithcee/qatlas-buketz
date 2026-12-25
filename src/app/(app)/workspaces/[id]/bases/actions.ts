"use server";

import { BASE_PROTECTED } from "@/app/_ui/base-locked";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionActor } from "@/lib/auth/access";
import type { Actor } from "@/lib/auth/actor";
import { baseTablePath, basePath, SIGN_IN_PATH } from "@/lib/auth/routes";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  BASE_NAME_MAX_LENGTH,
  changeBase,
  changeBaseTable,
  createBase,
  createBaseTable,
  duplicateBaseTable,
  getBase,
  getBaseTable,
  listBaseTables,
  type BaseChange,
} from "@/lib/bases";
import type { AddedPlace } from "../projekte/actions";

export type BaseState = {
  tone: "info" | "error";
  message: string;
  /** What was entered, kept in the form after a refusal. */
  entered?: { name: string; description: string };
} | null;

export type TableState = {
  tone: "info" | "error";
  message: string;
  /** What is stored now, after somebody else changed the table. */
  current?: { version: number; description: string };
  /** The name that was not saved, for the table it was entered in. */
  entered?: { tableId: string | null; name: string };
} | null;

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
// A browser sends the line breaks of a textarea as CRLF.
const text = (form: FormData, name: string) =>
  field(form, name).replace(/\r\n/g, "\n");

const FORBIDDEN = "Dafür fehlt dir die Berechtigung.";
const INVALID = {
  invalid_name: `Der Name ist leer oder länger als ${BASE_NAME_MAX_LENGTH} Zeichen.`,
  invalid_description: `Die Beschreibung ist länger als ${BASE_DESCRIPTION_MAX_LENGTH} Zeichen.`,
};
const TABLE_REFUSALS = {
  ...INVALID,
  // The same for what does not exist and what the account does not see.
  not_found: "Diese Tabelle gibt es hier nicht.",
  forbidden: FORBIDDEN,
  archived: "Die Base ist archiviert.",
  ...BASE_PROTECTED,
  invalid_after: "Diese Stelle gibt es nicht mehr. Versuche es erneut.",
  version_conflict:
    "Die Tabelle wurde inzwischen geändert. Prüfe den Stand und versuche es erneut.",
} as const;

/** The acting account of the session; without one the visitor is sent to the sign-in. */
async function actor() {
  const current = await getSessionActor(await headers());
  if (!current) redirect(SIGN_IN_PATH);
  return current;
}

export async function createBaseAction(
  _previous: BaseState,
  form: FormData,
): Promise<BaseState> {
  const workspaceId = field(form, "workspaceId");
  const entered = {
    name: field(form, "name"),
    description: text(form, "description"),
  };
  const result = await createBase(await actor(), workspaceId, entered);
  if (result.status === "created") {
    refresh();
    redirect(basePath(workspaceId, result.base.id));
  }
  const message =
    result.status === "invalid_name" || result.status === "invalid_description"
      ? INVALID[result.status]
      : FORBIDDEN;
  return { tone: "error", message, entered };
}

/** From the sidebar: under a default name, to be renamed in place. */
export async function addBaseAction(workspaceId: string): Promise<AddedPlace> {
  const result = await createBase(await actor(), workspaceId, {
    name: "Neue Base",
  });
  if (result.status !== "created") {
    return { status: "error", message: FORBIDDEN };
  }
  refresh();
  const { id, name, version } = result.base;
  return { status: "created", id, name, version };
}

async function change(
  form: FormData,
  input: Pick<BaseChange, "name" | "archived">,
  done: string,
): Promise<BaseState> {
  const who = await actor();
  const baseId = field(form, "baseId");
  const result = await changeBase(who, baseId, {
    ...input,
    version: Number(field(form, "version")),
  });
  switch (result.status) {
    case "changed":
      refresh();
      return { tone: "info", message: done };
    case "version_conflict": {
      refresh();
      const now = await getBase(who, baseId);
      return {
        tone: "error",
        message:
          "Die Base wurde inzwischen geändert. " +
          (now ? `Gespeichert ist jetzt der Name „${now.name}“. ` : "") +
          "Prüfe den Stand und versuche es erneut.",
      };
    }
    case "invalid_name":
      return { tone: "error", message: INVALID.invalid_name };
    default:
      return { tone: "error", message: FORBIDDEN };
  }
}

export async function renameBaseAction(
  _previous: BaseState,
  form: FormData,
): Promise<BaseState> {
  return change(form, { name: field(form, "name") }, "Name geändert.");
}

export async function archiveBaseAction(
  _previous: BaseState,
  form: FormData,
): Promise<BaseState> {
  const archived = field(form, "archived") === "true";
  return change(
    form,
    { archived },
    archived ? "Base archiviert." : "Base zurückgeholt.",
  );
}

/** Whether the base of the form lies in the workspace of the form. */
async function inWorkspace(who: Actor, form: FormData): Promise<boolean> {
  const base = await getBase(who, field(form, "baseId"));
  return base?.workspaceId === field(form, "workspaceId");
}

export async function createTableAction(
  _previous: TableState,
  form: FormData,
): Promise<TableState> {
  const who = await actor();
  const baseId = field(form, "baseId");
  const name = field(form, "name");
  const refused = (message: string): TableState => ({
    tone: "error",
    message,
    entered: { tableId: null, name },
  });
  if (!(await inWorkspace(who, form))) {
    return refused(TABLE_REFUSALS.not_found);
  }
  const result = await createBaseTable(who, baseId, { name });
  if (result.status !== "created")
    return refused(TABLE_REFUSALS[result.status]);
  refresh();
  redirect(baseTablePath(field(form, "workspaceId"), baseId, result.table.id));
}

/** From the menus: under a default name, to be renamed in place. */
export async function addBaseTableAction(
  _previous: unknown,
  form: FormData,
): Promise<AddedPlace> {
  const who = await actor();
  const baseId = field(form, "baseId");
  if (!(await inWorkspace(who, form))) {
    return { status: "error", message: TABLE_REFUSALS.not_found };
  }
  const result = await createBaseTable(who, baseId, { name: "Neue Tabelle" });
  if (result.status !== "created") {
    return { status: "error", message: TABLE_REFUSALS[result.status] };
  }
  refresh();
  const { id, name, version } = result.table;
  return { status: "created", id, name, version };
}

/**
 * What is done to one table, by `command`: rename, describe, duplicate, up, down, or move directly
 * behind `after`, "" for the front.
 */
export async function changeTableAction(
  _previous: TableState,
  form: FormData,
): Promise<TableState> {
  const who = await actor();
  const baseId = field(form, "baseId");
  const tableId = field(form, "tableId");
  const command = field(form, "command");
  const name = field(form, "name");
  const version = Number(field(form, "version"));
  const refused = (status: keyof typeof TABLE_REFUSALS): TableState => ({
    tone: "error",
    message: TABLE_REFUSALS[status],
    ...(command === "rename" && { entered: { tableId, name } }),
  });
  if (!(await inWorkspace(who, form))) return refused("not_found");
  const page = await listBaseTables(who, baseId, { limit: 500, after: null });
  const tables = page?.items ?? [];
  const at = tables.findIndex((table) => table.id === tableId);
  if (at < 0) return refused("not_found");

  if (command === "duplicate") {
    const result = await duplicateBaseTable(who, baseId, tableId, {
      name: `${tables[at]!.name.slice(0, BASE_NAME_MAX_LENGTH - 8)} (Kopie)`,
    });
    if (result.status !== "created") return refused(result.status);
    refresh();
    return { tone: "info", message: "Tabelle dupliziert." };
  }

  let wanted:
    { name: string } | { description: string } | { after: string | null };
  if (command === "rename") wanted = { name };
  else if (command === "describe") {
    wanted = { description: text(form, "description") };
  } else if (command === "move")
    wanted = { after: field(form, "after") || null };
  else if (command === "up" && at > 0) {
    wanted = { after: tables[at - 2]?.id ?? null };
  } else if (command === "down" && at < tables.length - 1) {
    wanted = { after: tables[at + 1]!.id };
  } else return null;
  const result = await changeBaseTable(who, baseId, tableId, {
    ...wanted,
    version,
  });
  if (result.status !== "changed") {
    if (result.status !== "version_conflict") return refused(result.status);
    refresh();
    const now = await getBaseTable(who, baseId, tableId);
    return {
      ...refused(result.status)!,
      ...(now && {
        current: { version: now.version, description: now.description },
      }),
    };
  }
  refresh();
  return {
    tone: "info",
    message:
      command === "rename"
        ? "Name geändert."
        : command === "describe"
          ? "Beschreibung gespeichert."
          : "Reihenfolge geändert.",
  };
}
