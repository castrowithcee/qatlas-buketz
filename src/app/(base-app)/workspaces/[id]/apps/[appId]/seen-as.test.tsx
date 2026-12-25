// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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
const showHead = (
  seenAs?: { people: typeof people; personId: string | null },
  pageId: string | null = null,
) => {
  at.pageId = pageId;
  render(
    <AppHead
      {...{ name: "Lager", icon: null, color: null, leaveTo: "/raus" }}
      pages={[
        { id: "p", name: "Heute", icon: null, href: "/p" },
        { id: "q", name: "Weine", icon: null, href: "/q" },
      ]}
      seenAs={seenAs && { ...address, ...seenAs }}
    />,
  );
};
const trigger = () => screen.getByRole("button", { name: /^Ansehen als/ });
const choices = () => screen.getAllByRole("menuitemradio");
const choose = (name: string) =>
  fireEvent.click(screen.getByRole("menuitemradio", { name }));

describe("the choice in the head of an app", () => {
  it("is only there for whoever has something to choose", () => {
    showHead();
    expect(screen.queryByText(/Ansehen als/)).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers the own sight and those who have access, and stays on the page", () => {
    showHead({ people, personId: null }, "q");
    expect(trigger().textContent).toBe("Ansehen als: Eigene Sicht");
    expect(
      choices().map((one) => [
        one.textContent,
        one.getAttribute("aria-checked"),
      ]),
    ).toEqual([
      ["Eigene Sicht", "true"],
      ["Mia Brandt", "false"],
      ["Omar Aziz", "false"],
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

  it("names the person, and leads to another one and back", () => {
    showHead({ people, personId: "mia" });
    expect(trigger().textContent).toBe("Ansehen als: Mia Brandt");
    choose("Omar Aziz");
    expect(at.push).toHaveBeenLastCalledWith(`${OWN}/ansehen-als/omar`);
    choose("Eigene Sicht");
    expect(at.push).toHaveBeenLastCalledWith(OWN);
  });

  it("can be searched once there are many", () => {
    const many = Array.from({ length: 30 }, (_, n) => ({
      ...{ id: `p${n}`, name: `Person ${n}` },
    }));
    showHead({ people: many, personId: null });
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "person 29" },
    });
    expect(choices().map((one) => one.textContent)).toEqual(["Person 29"]);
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
