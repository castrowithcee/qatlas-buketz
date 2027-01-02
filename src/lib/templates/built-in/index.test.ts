import { describe, expect, it } from "vitest";
import type { ViewSource } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/view-options";
import { BoardDocument } from "@/lib/boards/format";
import { normalizeBoardName } from "@/lib/boards/rules";
import { checkPage } from "@/lib/pages/format/validate";
import { pageToMarkdown } from "@/lib/pages/format/write";
import { normalizePageTitle } from "@/lib/pages/rules";
import { checkDetails } from "@/lib/projects/details";
import { PROJECT_HISTORY_ACCESS } from "@/lib/projects/history-access";
import { normalizeProjectName } from "@/lib/projects/name";
import { PROJECT_SHARING } from "@/lib/projects/sharing";
import { isSymbolName } from "@/lib/symbols/library";
import { normalizeSymbolColor } from "@/lib/symbols/rules";
import {
  isDescription,
  normalizeSectionName,
  normalizeTitle,
  PRIORITIES,
} from "@/lib/tasks/rules";
import {
  normalizeTeamspaceDescription,
  normalizeTeamspaceName,
} from "@/lib/teamspaces/rules";
import { resolveOptions } from "@/lib/views/content";
import {
  normalizeViewName,
  PRESENTATIONS,
  viewOptionsSchema,
} from "@/lib/views/rules";
import { entriesOf, parentKindOf, type Part, type PlacePart } from "../parts";
import { targetsOf } from "../relink";
import {
  isPlaceTemplate,
  normalizeTemplateDescription,
  normalizeTemplateName,
  TEMPLATE_KINDS,
} from "../rules";
import { idsIn, UUID } from "../shared";
import { BUILT_INS } from "./index";

// Whatever a file could have wrong and only shows when somebody uses the template.

/** A project of a member who may not add to the catalogs. */
const SOURCE: ViewSource = {
  me: "33333333-3333-4333-8333-333333333333",
  ...{ statuses: [], types: [], labels: [], sections: [], people: [] },
  ...{ peopleScope: { kind: "search_filter" }, fields: [] },
};

function checkContent(part: Part) {
  switch (part.kind) {
    case "page": {
      const checked = checkPage(part.page);
      expect(checked, part.title).toMatchObject({ ok: true });
      expect(normalizePageTitle(part.title)).toBe(part.title);
      expect([part.labels, part.fields]).toEqual([[], []]);
      // What a node says in Markdown that this version does not know.
      expect(pageToMarkdown(part.page)).not.toContain("::unsupported");
      return;
    }
    case "board":
      expect(normalizeBoardName(part.title)).toBe(part.title);
      expect(part.elements).not.toHaveLength(0);
      BoardDocument.create(part.elements);
      return;
    case "task":
      expect(normalizeTitle(part.title)).toBe(part.title);
      expect(isDescription(part.description), part.title).toBe(true);
      expect(PRIORITIES).toContain(part.priority);
      expect(part).toMatchObject({
        ...{ labels: [], type: null, fields: [], files: [], symbol: null },
      });
      return;
    case "project":
    case "teamspace":
      return checkPlace(part);
    // For all others see bases.test.ts.
  }
}

/** What the content of a part of a base gives an id of the template. */
function idsMadeBy(part: Part): string[] {
  switch (part.kind) {
    case "base": {
      const { tables, workflows } = part.base;
      return [
        ...tables.flatMap(({ id, fields, views }) => [
          id,
          ...fields.flatMap((field) => [
            field.id,
            ...(field.options ?? []).map((option) => option.id),
          ]),
          ...views.map((view) => view.id),
        ]),
        ...workflows.map(({ id }) => id),
      ];
    }
    case "base_entries":
      return entriesOf(part).map(({ id }) => id);
    case "base_app":
      return part.app.pages.flatMap(({ id, blocks }) => [
        id,
        ...blocks.map((block) => block.id),
      ]);
    default:
      return [];
  }
}

function checkPlace({ kind, title, place }: PlacePart) {
  // A member could not add what the workspace lacks, so it would be missing then.
  expect(place.catalogs).toEqual({
    lists: null,
    ...{ statuses: [], labels: [], taskTypes: [], fields: [] },
  });
  expect(place.files).toEqual([]);
  if (kind === "teamspace") {
    expect(normalizeTeamspaceName(title)).toBe(title);
    expect(normalizeTeamspaceDescription(place.description)).toBe(
      place.description,
    );
    expect(place.project).toBeNull();
    return;
  }
  expect(normalizeProjectName(title)).toBe(title);
  const project = place.project!;
  const { color, webLinks, sharing, historyAccess } = project;
  const { description } = place;
  const details = { description, color, webLinks };
  expect(checkDetails(details)).toEqual({ change: details });
  expect(PROJECT_SHARING).toContain(sharing);
  expect(PROJECT_HISTORY_ACCESS).toContain(historyAccess);
  expect([project.bindings, project.values]).toEqual([[], []]);
  for (const { name } of project.sections) {
    expect(normalizeSectionName(name)).toBe(name);
  }
  for (const { name, presentation, options } of project.views) {
    expect(normalizeViewName(name)).toBe(name);
    expect(PRESENTATIONS).toContain(presentation);
    expect(viewOptionsSchema.parse(options), name).toEqual(options);
    expect(resolveOptions(options, SOURCE).ignored, name).toEqual([]);
  }
}

describe("the built-in templates", () => {
  it("have ids and names of their own", () => {
    const ids = BUILT_INS.flatMap(({ id, parts }) => [
      id,
      ...parts.map((part) => part.id),
    ]);
    expect(
      ids.filter((id) => !UUID.test(id) || id !== id.toLowerCase()),
    ).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
    const names = BUILT_INS.map(({ name }) => name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(BUILT_INS.map((template) => [template.name, template] as const))(
    "%s is whole",
    (_, { kind, name, description, version, parts }) => {
      expect(TEMPLATE_KINDS).toContain(kind);
      expect(normalizeTemplateName(name)).toBe(name);
      expect(description).not.toBe("");
      expect(normalizeTemplateDescription(description)).toBe(description);
      expect(Number.isInteger(version) && version > 0).toBe(true);

      const seen = new Map<string, Part["kind"]>();
      for (const part of parts) {
        // Each behind the one above it.
        if (part.parentId !== null) {
          expect(seen.get(part.parentId), part.title).toBe(
            parentKindOf(part.kind),
          );
        }
        // Each behind those that it waits for, so that no two wait for each other.
        if (part.kind === "task") {
          for (const id of part.blockedBy) {
            expect(seen.get(id), part.title).toBe("task");
          }
        }
        seen.set(part.id, part.kind);
        const { symbol } = part;
        if (symbol) {
          expect(symbol.icon === null || isSymbolName(symbol.icon)).toBe(true);
          expect(
            symbol.color === null || normalizeSymbolColor(symbol.color),
          ).toBe(symbol.color === null || symbol.color);
        }
        checkContent(part);
      }

      const tops = parts.filter(({ parentId }) => parentId === null);
      const places = parts.filter((part) => isPlaceTemplate(part.kind));
      if (isPlaceTemplate(kind)) {
        expect(places.map((part) => part.kind)).toEqual([kind]);
        expect(parts.length).toBeGreaterThan(1);
        if (kind === "teamspace")
          expect([...seen.values()]).not.toContain("task");
      } else {
        // One topmost page or one board, and nothing else but pages below the page.
        expect(new Set(seen.values())).toEqual(new Set([kind]));
        expect(tops).toEqual([parts[0]]);
        if (kind === "board") expect(parts).toHaveLength(1);
      }

      const inner = new Set(seen.keys());
      const place = parts.find(
        (part): part is PlacePart =>
          part.kind === "project" || part.kind === "teamspace",
      );
      const sections = place?.place.project?.sections.map(({ id }) => id) ?? [];
      const folders = place?.place.folders.map(({ id }) => id) ?? [];
      for (const part of parts) {
        for (const target of targetsOf(part)) {
          expect(seen.get(target.id), part.title).toBe(target.kind);
        }
        if (part.kind === "task") {
          const { section, title } = part;
          expect(section === null || sections.includes(section), title).toBe(
            true,
          );
        }
      }
      // No id of anything else, also not in an address, and nobody is mentioned.
      const made = [...sections, ...folders, ...parts.flatMap(idsMadeBy)];
      const known = new Set([...inner, ...made]);
      expect(known.size).toBe(inner.size + made.length);
      expect([...idsIn(parts)].filter((id) => !known.has(id))).toEqual([]);
      expect(JSON.stringify(parts)).not.toMatch(/"mention"|:mention\[/);
    },
  );
});
