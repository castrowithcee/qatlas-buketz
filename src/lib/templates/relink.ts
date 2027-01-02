import type { AppDocument } from "@/lib/apps/format";
import { boardPath, filePath, pagePath, taskPath } from "@/lib/auth/routes";
import { fileOf, withFile } from "@/lib/boards/format";
import { INSTRUCTIONS_MAX_LENGTH } from "@/lib/instructions/text";
import { parseAnyAddress } from "@/lib/links/address";
import type { Target } from "@/lib/pages/collab";
import { listTargets } from "@/lib/pages/collab/targets";
import type { PagePlace } from "@/lib/pages/read";
import { PROJECT_DESCRIPTION_MAX_LENGTH } from "@/lib/projects/details";
import { DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";
import { withReferences } from "@/lib/workflows/references";
import type { Workflow } from "@/lib/workflows/schema";
import { entriesOf, type Part, type PartEntry } from "./parts";
import { relinkPage, type Relinking } from "./relink-page";
import { relinkPlainText, relinkText, targetsOfText } from "./relink-text";

/**
 * How the parts of a template name each other and everything else. Saving gives them ids of their own, using the template
 * gives those of the new objects. Without database access.
 */

/** Everything that the content of the part shows or refers to, except by an address. */
export function targetsOf(part: Part): Target[] {
  switch (part.kind) {
    case "page":
      return listTargets(part.page.content ?? []);
    case "board":
      return filesOf(part.elements.flatMap((element) => fileOf(element) ?? []));
    case "task":
      return [...targetsOfText(part.description), ...filesOf(part.files)];
    // What its links lead to, is looked for when they are made, see use-entries.ts.
    case "base_entries": {
      const entries = entriesOf(part);
      const files = entries.flatMap(({ files = {}, attached = [] }) => [
        ...Object.values(files).flat(),
        ...attached,
      ]);
      return [
        ...entries.flatMap((it) => targetsOfText(it.description ?? "")),
        ...filesOf(files),
      ];
    }
    case "base":
      return [];
    case "base_app": {
      const picture = pictureOf(part.app);
      return picture ? filesOf([picture]) : [];
    }
    default: {
      const { description, files, project } = part.place;
      return [
        // Of a teamspace it is plain text.
        ...(project ? targetsOfText(description) : []),
        ...filesOf(files.map(({ id }) => id)),
      ];
    }
  }
}
/** The file behind the sign-in of an app. It is all that an app shows beside its base. */
const pictureOf = ({ signIn }: AppDocument): string | null =>
  signIn?.background.kind === "file" ? signIn.background.fileId : null;
const filesOf = (ids: string[]): Target[] =>
  [...new Set(ids)].map((id) => ({ kind: "file", id }));

export function relinkPart<P extends Part>(part: P, relinking: Relinking): P {
  const { target, address } = relinking;
  /** The copy. Null for a file without one, which stays out: only what shows a file can do so from elsewhere. */
  const copyOf = (id: string) => {
    const next = target({ kind: "file", id });
    return next === id ? null : next;
  };
  switch (part.kind) {
    case "page":
      return { ...part, page: relinkPage(part.page, relinking) };
    case "board": {
      const elements = part.elements.map((element) => {
        const { link } = element;
        const file = fileOf(element);
        return {
          ...(file
            ? withFile(element, target({ kind: "file", id: file }) ?? undefined)
            : element),
          ...(typeof link === "string" && { link: address(link) }),
        };
      });
      return { ...part, elements };
    }
    case "task": {
      const { description, blockedBy, files } = part;
      const most = DESCRIPTION_MAX_LENGTH;
      return {
        ...part,
        description: relinkText(description, relinking, most),
        blockedBy: blockedBy.flatMap(
          (id) => target({ kind: "task", id }) ?? [],
        ),
        files: files.flatMap((id) => copyOf(id) ?? []),
      };
    }
    // What is in it has its ids since it was gathered.
    case "base":
      return part;
    case "base_app": {
      const { app } = part;
      const picture = pictureOf(app);
      if (picture === null) return part;
      const fileId = copyOf(picture);
      const background = fileId
        ? { kind: "file" as const, fileId }
        : { kind: "color" as const };
      const signIn = { ...app.signIn!, background };
      return { ...part, app: { ...app, signIn } };
    }
    case "base_entries": {
      const entries = entriesOf(part).map((entry) => {
        const { files, attached, description, ...rest } = entry;
        const copies = (ids: string[]) => ids.flatMap((id) => copyOf(id) ?? []);
        return {
          ...rest,
          ...(files && {
            files: Object.fromEntries(
              Object.entries(files).map(([field, ids]) => [field, copies(ids)]),
            ),
          }),
          ...(attached && { attached: copies(attached) }),
          ...(description && {
            description: relinkText(
              description,
              relinking,
              DESCRIPTION_MAX_LENGTH,
            ),
          }),
        } satisfies PartEntry;
      });
      return { ...part, entries: JSON.stringify(entries) };
    }
    default: {
      const { project, ...place } = part.place;
      return {
        ...part,
        place: {
          ...place,
          files: place.files.flatMap((file) => {
            const id = copyOf(file.id);
            return id ? [{ ...file, id }] : [];
          }),
          ...(project && {
            description: relinkText(
              place.description,
              relinking,
              PROJECT_DESCRIPTION_MAX_LENGTH,
            ),
          }),
          project: project && {
            ...project,
            instructions: relinkPlainText(
              project.instructions,
              relinking,
              INSTRUCTIONS_MAX_LENGTH,
            ),
            webLinks: project.webLinks.map((link) => ({
              ...link,
              url: address(link.url),
            })),
            workflows: project.workflows.map((workflow) => ({
              ...workflow,
              published: relinkWorkflow(workflow.published, target),
              draft: relinkWorkflow(workflow.draft, target),
            })),
          },
        },
      };
    }
  }
}

/** A workflow can name its own project, which has another id in the template and in the new project. */
function relinkWorkflow(
  workflow: Workflow | null,
  target: Relinking["target"],
): Workflow | null {
  const same = (id: string) => id;
  return (
    workflow &&
    withReferences(workflow, {
      object: (of, id) => target({ kind: of, id } as Target) ?? id,
      ...{ field: same, person: same, value: (value) => value },
    })
  );
}

type IdOf = (target: Target) => string | undefined;

/**
 * Lets an address of an object that has a new id lead to that. place: where the new objects are. Null for the parts of a
 * template, whose addresses name neither a host nor where the original was.
 */
export const relinkAddress =
  (
    instance: URL,
    workspaceId: string,
    place: PagePlace | { kind: "base"; id: string } | null,
    idOf: IdOf,
  ) =>
  (href: string): string => {
    const found = parseAnyAddress(href, instance);
    const id = found && idOf(found);
    if (!id) return href;
    const { pathname, search, hash } = new URL(href, instance);
    // An address in the template needs some place to be read again.
    const at =
      place && place.kind !== "base"
        ? place
        : { kind: "teamspace" as const, id };
    const host = place ? instance.origin : "";
    switch (found.kind) {
      case "board":
        return `${host}${boardPath(workspaceId, at, id)}${search}${hash}`;
      case "page":
        return `${host}${pagePath(workspaceId, at, id)}${search}${hash}`;
      // What stands behind these names a comment, a saved view or people of the original.
      case "task":
        return `${host}${taskPath(workspaceId, at.id, id)}`;
      case "project":
      case "teamspace":
        return `${host}${pathname.replace(new RegExp(found.id, "i"), id)}`;
      default: {
        const path = pathname.startsWith("/api/")
          ? `/api/v1/files/${id}/content`
          : filePath(workspaceId, place, id);
        return `${host}${path}${search}${hash}`;
      }
    }
  };
