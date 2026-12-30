import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { PeoplePage } from "@/lib/people/rules";
import { Menu } from "@/app/_ui/menu";
import {
  peopleItems,
  PeopleProvider,
  usePeopleSearch,
} from "@/app/_ui/people-search";

/** The page of people-menu.spec.ts, without the app. It is not part of it. */

const OWN = { id: "", name: "Eigene Sicht" };
const MIA = { id: "mia", name: "Mia Brandt" };
const person = (id: string, name: string) => ({
  ...{ id, name, email: null, groups: [], external: false },
});
const PEOPLE = [
  person("me", "Vera Vogt"),
  person(MIA.id, MIA.name),
  person("omar", "Omar Aziz"),
];

/** Lets the server answer, which happens only when the test says so. */
const answer = Promise.withResolvers<PeoplePage>();
Object.assign(window, {
  answer: () => answer.resolve({ items: PEOPLE, next: null }),
});

function Choice() {
  const [isOpen, setOpen] = useState(false);
  const [chosen, setChosen] = useState(MIA.id);
  const people = usePeopleSearch(
    isOpen ? { scope: { kind: "app_eyes", appId: "a" }, known: [MIA] } : null,
    { fixed: [OWN], chosen: [chosen] },
  );
  return (
    <Menu
      label="Ansehen als"
      value={chosen}
      items={peopleItems(people, [chosen])}
      lookup={people.lookup}
      onToggle={setOpen}
      onSelect={setChosen}
    >
      {[OWN, ...PEOPLE].find(({ id }) => id === chosen)!.name}
    </Menu>
  );
}

createRoot(document.getElementById("root")!).render(
  <PeopleProvider accountId="me" find={() => answer.promise}>
    <Choice />
  </PeopleProvider>,
);
