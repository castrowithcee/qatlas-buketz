import { expect, it } from "vitest";
import type { Page } from "../format/types";
import { writeText } from "./text-output";

it("names only the kind of a new reference", () => {
  const target = "0b7f7c1e-0000-4000-8000-000000000001";
  const page = {
    formatVersion: 1,
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: {},
        content: [
          { type: "text", text: "Siehe " },
          { type: "reference", attrs: { kind: "task", target } },
        ],
      },
    ],
  } as unknown as Page;
  expect(writeText("Siehe", page).trim()).toBe(
    `Siehe :ref[Aufgabe]{task="${target}"}`,
  );
});
