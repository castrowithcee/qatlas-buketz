import { describe, expect, it, vi } from "vitest";
import { TASK_SECTIONS } from "./sections";

vi.mock("server-only", () => ({}));

describe("TASK_SECTIONS", () => {
  it("puts adding below the sections and the comments at the end", () => {
    expect(TASK_SECTIONS.map(({ name }) => name)).toEqual([
      "DescriptionSection",
      "SubtasksSection",
      "DependenciesSection",
      "LinksSection",
      "EntriesSection",
      "ChatSection",
      "AttachmentsSection",
      "AddSection",
      "ProjectsSection",
      "CommentsSection",
    ]);
  });
});
