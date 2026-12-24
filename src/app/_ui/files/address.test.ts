import { expect, it } from "vitest";
import { encodeCursor } from "@/lib/api/query";
import { listQuery, readList } from "./address";

const read = (query: string) => readList(new URLSearchParams(query));
const after = {
  kind: "file" as const,
  name: "plan",
  id: "11111111-1111-4111-8111-111111111111",
};

it("reads back what it wrote", () => {
  const address = { placeIds: ["a", "b"], parts: 3, after };
  expect(read(listQuery(address))).toEqual(address);
  expect(listQuery({ placeIds: [], parts: 1, after: null })).toBe("");
});

it.each([
  "seiten=0",
  "seiten=1.5",
  "seiten=x",
  "ab=x",
  `ab=${encodeCursor({ ...after, id: "x" })}`,
  `ab=${encodeCursor({ ...after, name: "a\0" })}`,
])("leaves out %s", (query) => {
  expect(read(query)).toEqual({ placeIds: [], parts: 1, after: null });
});

it("ends at the most that is drawn at once", () => {
  expect(read("seiten=99").parts).toBe(10);
});
