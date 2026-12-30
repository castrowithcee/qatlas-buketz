import { expect, it } from "vitest";
import { WORKSPACE_SETS } from "@/lib/workspaces/begin-rules";
import { isPlaceTemplate } from "../rules";
import { BUILT_INS } from "./index";
import { BUILT_IN_SETS } from "./sets";

const kindOf = (id: string) => BUILT_INS.find((it) => it.id === id)?.kind;

it.each(WORKSPACE_SETS)(
  "the set %s is made of places and what is in them",
  (set) => {
    const entries = BUILT_IN_SETS[set];
    expect(entries.length).toBeGreaterThan(0);
    expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
    for (const [i, { id, into }] of entries.entries()) {
      const kind = kindOf(id);
      expect(kind, id).toBeDefined();
      expect(isPlaceTemplate(kind!), id).toBe(into === undefined);
      if (into === undefined) continue;
      // Its place is made in front of it, and a base takes neither pages nor boards.
      expect(entries.slice(0, i).map((it) => it.id)).toContain(into);
      expect(["project", "teamspace"]).toContain(kindOf(into));
    }
  },
);
