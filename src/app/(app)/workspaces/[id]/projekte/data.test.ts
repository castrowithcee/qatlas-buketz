import { describe, expect, it, vi } from "vitest";
import type { ProjectView } from "@/lib/views/projects";
import { projectViewOptionsSchema } from "@/lib/views/rules";
import { openProjectView, projectViewItems } from "./data";
import { DEFAULT_PROJECT_VIEW, type ProjectSource } from "./view-options";

vi.mock("@/lib/db", () => ({ withActingAccount: vi.fn() }));

const HIDDEN = "00000000-0000-4000-8000-000000000099";
const VIEW = "00000000-0000-4000-8000-000000000001";
const source: ProjectSource = {
  me: "me",
  statuses: [],
  peopleScope: { kind: "search_filter" },
  people: [],
  groups: [],
  fields: [],
};
const view = (options: object): ProjectView => ({
  id: VIEW,
  workspaceId: VIEW,
  name: "Von mir",
  shared: true,
  own: false,
  canChange: false,
  presentation: "board",
  options: projectViewOptionsSchema.parse(options),
  version: 1,
});

describe("a saved view of the overview", () => {
  it("keeps „ich“ and names what is left out without its id", () => {
    const [item] = projectViewItems(
      [
        view({
          group: `feld.${HIDDEN}`,
          filters: {
            leitung: ["ich", HIDDEN],
            [`feld.${HIDDEN}`]: ["ohne"],
          },
        }),
      ],
      "/p",
      source,
    );
    expect(item!.href).toBe(
      `/p?darstellung=kanban&leitung=ich&ansicht=${VIEW}`,
    );
    expect(item!.ignored).toEqual([
      "die Gruppierung",
      "ein Wert im Filter „Leitung“",
      "ein Filter nach einem Feld, das es hier nicht mehr gibt",
    ]);
    expect(item!.ignored.join()).not.toContain(HIDDEN);
  });

  it("decides the presentation unless the address does", () => {
    const items = projectViewItems([view({})], "/p", source);
    const open = (asked: object) =>
      openProjectView({ ...DEFAULT_PROJECT_VIEW, ...asked }, items);
    expect(open({}).options.presentation).toBe("table");
    expect(open({ view: "stand" })).toMatchObject({
      options: { view: "stand", presentation: "board" },
      unavailable: false,
    });
    expect(open({ view: VIEW }).options.presentation).toBe("board");
    expect(
      open({ view: VIEW, presentation: "table" }).options.presentation,
    ).toBe("table");
    expect(open({ view: HIDDEN })).toMatchObject({
      options: { view: undefined, presentation: "table" },
      unavailable: true,
    });
  });
});
