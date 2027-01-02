// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { use, useState } from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { finderOf, WithPeople } from "@/app/_ui/people-test";
import { AppHead } from "./app-head";
import { SeenAsNote } from "./seen-as";

const at = vi.hoisted(() => ({
  pageId: null as string | null,
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: at.push }),
  useSelectedLayoutSegment: () => at.pageId,
}));
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  at.pageId = null;
  at.push.mockReset();
});
afterEach(cleanup);

const address = { workspaceId: "w", appId: "a" };
const OWN = "/workspaces/w/apps/a";
const people = [
  { id: "mia", name: "Mia Brandt" },
  { id: "omar", name: "Omar Aziz" },
];
const EVERYBODY = { id: "nobody", name: "Ohne Konto" };
const showHead = (
  seenAs?: { others?: typeof people; person: (typeof people)[number] | null },
  pageId: string | null = null,
) => {
  at.pageId = pageId;
  render(
    <WithPeople find={finderOf(people)}>
      <AppHead
        {...{ name: "Lager", icon: null, color: null, leaveTo: "/raus" }}
        pages={[
          { id: "p", name: "Heute", icon: null, href: "/p" },
          { id: "q", name: "Weine", icon: null, href: "/q" },
        ]}
        seenAs={seenAs && { ...address, others: [], ...seenAs }}
      />
    </WithPeople>,
  );
};
const trigger = () => screen.getByRole("button", { name: /^Ansehen als/ });
const choices = () => screen.getAllByRole("menuitemradio");
/** Those who have access are only asked for once it is open. */
const open = async () => {
  const menu = screen.getByLabelText("Ansehen als", {
    selector: "[popover]",
  });
  fireEvent(menu, Object.assign(new Event("toggle"), { newState: "open" }));
  await screen.findByRole("menuitemradio", { name: /Omar Aziz/ });
};
const choose = (name: string) =>
  fireEvent.click(
    screen.getByRole("menuitemradio", { name: new RegExp(`${name}$`) }),
  );

describe("the choice in the head of an app", () => {
  it("is only there for whoever has something to choose", () => {
    showHead();
    expect(screen.queryByText(/Ansehen als/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the own sight and those who have access, and stays on the page", async () => {
    showHead({ person: null, others: [EVERYBODY] }, "q");
    expect(trigger().textContent).toBe("Ansehen als: Eigene Sicht");
    await open();
    expect(
      choices().map((one) => [
        one.textContent,
        one.getAttribute("aria-checked"),
      ]),
    ).toEqual([
      ["Eigene Sicht", "true"],
      ["Ohne Konto", "false"],
      ["MBMia Brandt", "false"],
      ["OAOmar Aziz", "false"],
    ]);
    choose("Omar Aziz");
    expect(at.push).toHaveBeenLastCalledWith(`${OWN}/ansehen-als/omar/q`);
    // It is seen that way already.
    choose("Eigene Sicht");
    expect(at.push).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", { name: "Weine" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("names the person, and leads to another one and back", async () => {
    showHead({ person: people[0]! });
    expect(trigger().textContent).toBe("Ansehen als: MBMia Brandt");
    await open();
    choose("Omar Aziz");
    expect(at.push).toHaveBeenLastCalledWith(`${OWN}/ansehen-als/omar`);
    choose("Eigene Sicht");
    expect(at.push).toHaveBeenLastCalledWith(OWN);
  });

  it("leads back while the page of the person is still loading", async () => {
    let load: (page: Promise<void>) => void;
    function Page() {
      const [page, setPage] = useState<Promise<void>>();
      load = setPage;
      if (page) use(page);
      return null;
    }
    at.push.mockImplementation(() => load(new Promise(() => {})));
    showHead({ person: null });
    render(<Page />);
    await open();
    choose("Omar Aziz");
    choose("Eigene Sicht");
    expect(at.push.mock.calls).toEqual([[`${OWN}/ansehen-als/omar`], [OWN]]);
  });

  it("finds somebody by typing, and nobody else with Enter", async () => {
    showHead({ person: null });
    await open();
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "xyz" } });
    await screen.findByText("Nichts gefunden");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(at.push).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "oma" } });
    await waitFor(() =>
      expect(choices().map((one) => one.textContent)).toEqual(["OAOmar Aziz"]),
    );
    fireEvent.keyDown(search, { key: "Enter" });
    expect(at.push).toHaveBeenLastCalledWith(`${OWN}/ansehen-als/omar`);
  });
});

describe("the note below the app", () => {
  const show = (isLimited: boolean, name: string | null = "Mia Brandt") => {
    render(<SeenAsNote {...address} {...{ name, isLimited }} />);
    return screen.getByRole("complementary", { name: "Ansehen als" });
  };

  it("tells whose eyes it is seen with, and leads back to the same page", () => {
    at.pageId = "q";
    const note = show(false);
    expect(note.textContent).toContain(
      "Du siehst die App mit den Augen von Mia Brandt. Ändern kannst du hier nichts.",
    );
    expect(note.textContent).not.toContain("fehlen");
    expect(
      within(note).getByRole("link", { name: "Beenden" }).getAttribute("href"),
    ).toBe(`${OWN}/q`);
  });

  it("names nobody for what everybody gets", () => {
    expect(show(false, null).textContent).toContain(
      "Du siehst die App, wie sie ohne Konto im Internet steht. Ändern kannst du hier nichts.",
    );
  });

  it("says in general that something can be missing", () => {
    expect(show(true).textContent).toContain(
      "Werte aus Bereichen, die du selbst nicht siehst, können fehlen.",
    );
  });
});
