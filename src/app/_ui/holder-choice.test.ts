import { expect, it } from "vitest";
import { groupChoice, readHolder } from "./holder-choice";

const id = "0197a000-0000-7000-8000-000000000001";

it("tells an account, a group and what was typed apart", () => {
  expect(readHolder(` ${id} `)).toEqual({ kind: "user", id });
  expect(readHolder(groupChoice(id))).toEqual({ kind: "group", id });
  for (const text of ["a@example.org", "group:Einkauf", "Einkauf", ""]) {
    expect(readHolder(text)).toEqual({ kind: "typed", text });
  }
});
