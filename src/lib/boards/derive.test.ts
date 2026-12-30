import { expect, it } from "vitest";
import { boardPath, fileContentPath, teamspacePath } from "@/lib/auth/routes";
import { namedBy, wordsOf } from "./derive";
import type { BoardElement } from "./format";

const instance = new URL("https://qatlas-one.example.com");
const id = (digit: number) =>
  `${`${digit}`.repeat(8)}-0000-4000-8000-000000000000`;
const element = (
  of: string,
  index: string,
  fields: Record<string, unknown>,
): BoardElement => ({ id: of, index, type: "rectangle", ...fields });

it("takes the words as they are shown, from back to front", () => {
  expect(
    wordsOf([
      element("c", "a3", { type: "frame", name: "Phase zwei" }),
      element("a", "a1", {
        type: "text",
        text: "lang\ner",
        originalText: "langer Satz",
      }),
      element("b", "a2", { type: "text", text: "Mitte\0\ud800" }),
      element("d", "a4", { type: "image", name: "bild.png", text: "nein" }),
      element("e", "a5", { type: "text", text: " " }),
      element("f", "a6", { type: "frame", name: null }),
    ]),
  ).toBe("langer Satz\nMitte\ufffd\nPhase zwei");
});

it("names images and what links lead to within the instance", () => {
  const place = { kind: "project" as const, id: id(1) };
  expect(
    namedBy(
      [
        element("a", "a1", {
          type: "image",
          customData: { file: id(2).toUpperCase() },
          link: `${instance.origin}${boardPath(id(9), place, id(3))}`,
        }),
        element("b", "a2", { link: teamspacePath(id(9), id(4)) }),
        element("c", "a3", { link: fileContentPath(id(5)) }),
        element("d", "a4", { link: "https://example.org/" }),
        element("e", "a5", { link: null }),
      ],
      instance,
    ),
  ).toEqual([
    { element: "a", kind: "image", id: id(2) },
    { element: "a", kind: "board", id: id(3) },
    { element: "b", kind: "teamspace", id: id(4) },
    { element: "c", kind: "file", id: id(5) },
  ]);
});
