import type { Actor } from "@/lib/auth/actor";
import { CATALOGS, listCatalogPage, type Catalog } from "@/lib/catalogs";
import {
  listFieldsPage,
  listOptionsPage,
  listProjectFieldAccounts,
  listProjectFieldsPage,
  type NameCursor,
  type PositionCursor,
} from "@/lib/fields";
import { listProjectsForExport } from "@/lib/projects";
import { listSections } from "@/lib/tasks";
import { listTeamspacesPage } from "@/lib/teamspaces";
import { allPages, StreamedList } from "./json";

/**
 * The lists of the export of a workspace. Each one reads page by page, inside the snapshot and
 * through the operations of the area that owns the data, whose access checks apply. The entries
 * are part of the format, src/lib/api/endpoints/workspace-export.ts describes them.
 */

export type ExportContext = {
  actor: Actor;
  workspaceId: string;
  /**
   * Throws unless the actor still has access to the place. To be awaited before what belongs to one
   * place is read: the snapshot itself never notices that a right has ended.
   */
  enterPlace: (placeId: string) => Promise<void>;
};

const PAGE = 100;
/** Their descriptions can be long. */
const PROJECT_PAGE = 20;
/** Only a change needs it. JSON has no undefined, so it is left out. */
const WITHOUT_VERSION = { version: undefined };

async function* catalog({ actor, workspaceId }: ExportContext, name: Catalog) {
  for await (const entry of allPages((after: PositionCursor | null) =>
    listCatalogPage(actor, workspaceId, name, { limit: PAGE, after }),
  )) {
    yield { ...entry, ...WITHOUT_VERSION };
  }
}

async function* options(
  { actor, workspaceId }: ExportContext,
  fieldId: string,
) {
  for await (const option of allPages((after: PositionCursor | null) =>
    listOptionsPage(actor, workspaceId, fieldId, { limit: PAGE, after }),
  )) {
    yield { ...option, ...WITHOUT_VERSION };
  }
}

async function* fields(context: ExportContext) {
  const { actor, workspaceId } = context;
  for await (const field of allPages((after: NameCursor | null) =>
    listFieldsPage(actor, workspaceId, { limit: PAGE, after }),
  )) {
    yield {
      ...field,
      ...WITHOUT_VERSION,
      options: new StreamedList(options(context, field.id)),
    };
  }
}

async function* projectFields({ actor }: ExportContext, projectId: string) {
  let accounts: { id: string; name: string }[] | undefined;
  for await (const bound of allPages((after: PositionCursor | null) =>
    listProjectFieldsPage(actor, projectId, { limit: PAGE, after }),
  )) {
    const { id, fieldId, target, required, defaultValue, type } = bound;
    const isPerson = type === "person" && defaultValue !== null;
    if (isPerson) accounts ??= await listProjectFieldAccounts(actor, projectId);
    yield {
      id,
      fieldId,
      target,
      required,
      defaultValue: isPerson
        ? (accounts!.find((account) => account.id === defaultValue) ?? null)
        : defaultValue,
    };
  }
}

async function* sections({ actor }: ExportContext, projectId: string) {
  for await (const { id, name } of allPages((after: PositionCursor | null) =>
    listSections(actor, projectId, { limit: PAGE, after }),
  )) {
    yield { id, name };
  }
}

async function* projects(context: ExportContext) {
  const { actor, workspaceId, enterPlace } = context;
  for await (const project of allPages((after: string | null) =>
    listProjectsForExport(actor, workspaceId, { limit: PROJECT_PAGE, after }),
  )) {
    await enterPlace(project.id);
    yield {
      ...project,
      sections: new StreamedList(sections(context, project.id)),
      fields: new StreamedList(projectFields(context, project.id)),
    };
  }
}

async function* teamspaces({ actor, workspaceId, enterPlace }: ExportContext) {
  for (const archived of [false, true]) {
    for await (const teamspace of allPages((after: NameCursor | null) =>
      listTeamspacesPage(actor, workspaceId, { archived, limit: PAGE, after }),
    )) {
      await enterPlace(teamspace.id);
      const { id, name, description, responsibleGroup } = teamspace;
      yield { id, name, description, archived, responsibleGroup };
    }
  }
}

/** The lists of the document in the order in which they are written, after its head. */
export function workspaceLists(context: ExportContext) {
  return {
    catalogs: Object.fromEntries(
      CATALOGS.map((name) => [name, new StreamedList(catalog(context, name))]),
    ),
    fields: new StreamedList(fields(context)),
    projects: new StreamedList(projects(context)),
    teamspaces: new StreamedList(teamspaces(context)),
  };
}
