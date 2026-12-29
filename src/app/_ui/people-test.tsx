import { act, fireEvent, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { FoundPerson } from "@/lib/people/rules";
import { findOptions } from "./option";
import { PeopleProvider, type FindPeople } from "./people-search";

const PAGE = 20;

/** For tests: a server that finds these people by their name or group, the acting account and the last ones first. */
export function finderOf(
  people: (Pick<FoundPerson, "id" | "name"> & Partial<FoundPerson>)[],
  me = "me",
): FindPeople {
  return async (_scope, { text, recent, after }) => {
    const rank = ({ id }: { id: string }) =>
      id === me ? -1 : recent.includes(id) ? recent.indexOf(id) : 100;
    const found = findOptions(
      people.map(({ groups = [], ...person }) => ({
        email: null,
        external: false,
        ...person,
        groups,
        detail: groups.map(({ name }) => name).join(", "),
      })),
      text,
    ).toSorted((a, b) => (text ? 0 : rank(a) - rank(b)));
    const start = after?.rank ?? 0;
    const end = start + PAGE;
    return {
      items: found
        .slice(start, end)
        .map(({ id, name, email, groups, external }) => ({
          id,
          name,
          email,
          groups,
          external,
        })),
      next: end < found.length ? { rank: end, name: "", id: "" } : null,
    };
  };
}

/** For tests: around what offers people. */
export const WithPeople = ({
  find,
  children,
}: {
  find: FindPeople;
  children: ReactNode;
}) => (
  <PeopleProvider accountId="me" find={find}>
    {children}
  </PeopleProvider>
);

/** For tests: chooses a person or group by the name, or an address, in the list that a control opens. */
export async function pickPerson(
  control: HTMLElement,
  name: string,
  typed = "",
) {
  // happy-dom has no popover API.
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  fireEvent.click(control);
  // Its code is loaded when it opens for the first time.
  const list = await screen.findByRole("listbox", {}, { timeout: 10_000 });
  await act(async () => {});
  if (typed) {
    const search = screen.getByRole("searchbox");
    // React Aria goes by what the browser says about it before.
    act(() => {
      search.dispatchEvent(
        new InputEvent("beforeinput", { inputType: "insertText" }),
      );
    });
    fireEvent.change(search, { target: { value: typed } });
  }
  fireEvent.click(await within(list).findByText(name));
  await act(async () => {});
}
