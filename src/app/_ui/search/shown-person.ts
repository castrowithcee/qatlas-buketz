import type { PersonHit } from "@/lib/search";
import type { ShownHit } from "./hit";

/** In a list with other hits. Its id is none of an account: somebody can be there once for each workspace. */
export type ShownPerson = { kind: "person"; id: string; person: PersonHit };
export type AnyHit = ShownHit | ShownPerson;

export const shownPerson = (person: PersonHit): ShownPerson => ({
  kind: "person",
  id: `${person.workspace.id} ${person.id}`,
  person,
});
export const isPerson = (hit: AnyHit): hit is ShownPerson =>
  hit.kind === "person";
