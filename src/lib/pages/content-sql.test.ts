import { expect, it } from "vitest";
import * as Y from "yjs";
import { EMPTY_STATE } from "./content-sql";

it("knows the state of a page without blocks", () => {
  expect(EMPTY_STATE).toEqual(Y.encodeStateAsUpdate(new Y.Doc()));
});
