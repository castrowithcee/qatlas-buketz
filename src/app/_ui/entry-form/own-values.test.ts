import { expect, it } from "vitest";
import type { FormField } from "@/lib/apps";
import { namesOf, rebase, textsOf, valueText, withChosen } from "./own-values";

const former = { id: "s1", name: "Früher", color: "red" as const };
const values = {
  ...{ name: "Clara", count: 2.5, day: "2026-05-01", yes: false },
  ...{ state: former, wine: [{ id: "w1", name: null }] },
};
const field = (fieldId: string, type: FormField["type"], more = {}) => ({
  ...{ fieldId, type, name: fieldId, ...more },
});

it("turns what an entry has into what the inputs take and back into text", () => {
  expect(textsOf(values)).toEqual({
    ...{ name: ["Clara"], count: ["2.5"], day: ["2026-05-01"] },
    ...{ yes: ["false"], state: ["s1"], wine: ["w1"] },
  });
  expect(namesOf(values)).toEqual({ s1: "Früher", w1: "Ohne Namen" });
  const said = [
    ...[field("name", "text"), field("count", "number"), field("day", "date")],
    ...[field("yes", "checkbox"), field("state", "single_select")],
    ...[field("wine", "link"), field("mail", "email")],
  ].map((one) => valueText(one, values));
  expect(said).toEqual([
    ...["Clara", "2,5", "01.05.2026", "Nein", "Früher", "Ohne Namen", "leer"],
  ]);
});

it("offers what is chosen although nobody chooses it any more", () => {
  const open = { id: "s2", name: "Offen", color: "green" as const };
  const [state] = withChosen(
    [field("state", "single_select", { options: [open] })],
    values,
  );
  expect(state!.options).toEqual([open, former]);
  expect(withChosen([state!], values)[0]!.options).toHaveLength(2);
});

it("keeps what was entered, and takes the rest from the entry as it is now", () => {
  const before = { name: "Clara", count: 2, mail: "a", note: "x" };
  const now = { name: "Clara H.", count: 4, mail: "a" };
  const entered = { name: ["Clara"], count: ["3"], mail: [], note: ["x"] };
  expect(rebase(entered, before, now)).toEqual({
    texts: { name: ["Clara H."], count: ["3"], mail: [] },
    against: ["count"],
  });
  // Both have come to the same.
  expect(rebase({ count: ["4"] }, { count: 2 }, { count: 4 })).toEqual({
    ...{ texts: { count: ["4"] }, against: [] },
  });
});
