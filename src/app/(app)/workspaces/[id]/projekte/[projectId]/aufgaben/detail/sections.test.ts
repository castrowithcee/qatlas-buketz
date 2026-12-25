import { describe, expect, it, vi } from "vitest";
import { TASK_SECTIONS } from "./sections";

vi.mock("server-only", () => ({}));

describe("TASK_SECTIONS", () => {
  it("puts further projects below the comments", () => {
    expect(TASK_SECTIONS.map(({ name }) => name)).toEqual([
      "DescriptionSection",
      "LinksSection",
      "EntriesSection",
      "SubtasksSection",
      "DependenciesSection",
      "AttachmentsSection",
      "CommentsSection",
      "ProjectsSection",
    ]);
  });
});
