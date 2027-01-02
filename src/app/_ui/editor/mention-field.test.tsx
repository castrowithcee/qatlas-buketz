// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SafeMarkdown } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/markdown";
import { finderOf, WithPeople } from "../people-test";
import { MentionTextarea } from "./mention-field";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const anna = { id: "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a01", name: "Anna" };
const ben = { id: "0b8f4c1e-6d0a-4a55-9b1c-2f6f3f0f8a02", name: "Ben" };
const mention = (person: typeof anna) =>
  `[@${person.name}](qatlas-one:account/${person.id})`;

function Field({
  search,
}: {
  search: (name: string) => Promise<(typeof anna)[]>;
}) {
  const [value, setValue] = useState("");
  return (
    <>
      <label htmlFor="text">Text</label>
      <MentionTextarea
        id="text"
        value={value}
        onText={setValue}
        search={search}
      />
    </>
  );
}

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Text");
async function type(value: string) {
  fireEvent.change(field(), {
    target: { value, selectionStart: value.length, selectionEnd: value.length },
  });
  await act(() => vi.advanceTimersByTimeAsync(200));
}
const options = () => screen.queryAllByRole("option");
const press = (key: string) => fireEvent.keyDown(field(), { key });

describe("MentionTextarea", () => {
  it("offers people after @ and writes the chosen mention with the keyboard", async () => {
    render(<Field search={vi.fn(async () => [anna, ben])} />);
    await type("Hallo @");
    // Each behind the initials of the picture.
    expect(options().map((option) => option.textContent)).toEqual([
      "AAnna",
      "BBen",
    ]);
    expect(screen.getByRole("status").textContent).toBe(
      "2 Personen zur Auswahl",
    );
    press("ArrowUp");
    expect(field().getAttribute("aria-activedescendant")).toBe(
      options()[1]!.id,
    );
    press("Enter");
    expect(field().value).toBe(`Hallo ${mention(ben)} `);
    expect(options()).toEqual([]);
  });

  it("asks for those chosen last, remembers who was, and shows what tells them apart", async () => {
    localStorage.clear();
    const search = vi.fn(async () => [{ ...anna, detail: "Vertrieb" }, ben]);
    render(
      <WithPeople find={finderOf([])}>
        <Field search={search} />
      </WithPeople>,
    );
    await type("@");
    expect(search).toHaveBeenLastCalledWith("", []);
    expect(options()[0]!.textContent).toBe("AAnnaVertrieb");
    press("Enter");
    expect(field().value).toBe(`${mention(anna)} `);
    await type("@");
    expect(search).toHaveBeenLastCalledWith("", [anna.id]);
    await type("@Be");
    expect(search).toHaveBeenLastCalledWith("Be", []);
  });

  it("opens nothing within a word, and Escape closes only the list", async () => {
    const search = vi.fn(async () => [anna]);
    const outer = vi.fn();
    render(
      <div onKeyDown={outer}>
        <Field search={search} />
      </div>,
    );
    await type("a@b");
    expect(search).not.toHaveBeenCalled();
    await type("@An");
    press("Escape");
    expect(options()).toEqual([]);
    expect(outer).not.toHaveBeenCalled();
    await type("@Ann");
    expect(options()).toEqual([]);
    press("Escape");
    expect(outer).toHaveBeenCalledOnce();
  });

  it("shows no list for an answer to an earlier text", async () => {
    let early: (people: (typeof anna)[]) => void = () => {};
    render(
      <Field
        search={(name) =>
          name === "A"
            ? new Promise((resolve) => (early = resolve))
            : Promise.resolve([ben])
        }
      />,
    );
    await type("@A");
    await type("@B");
    await act(async () => early([anna]));
    expect(options().map((option) => option.textContent)).toEqual(["BBen"]);
  });
});

describe("mentions in SafeMarkdown", () => {
  it("shows the name of the account, or plain text without one", () => {
    const { container } = render(
      <SafeMarkdown mentions={{ [anna.id]: "Anna Neu" }}>
        {`${mention(anna)} ${mention(ben)} [x](qatlas-one:other) ![y](qatlas-one:account/${anna.id})`}
      </SafeMarkdown>,
    );
    expect(screen.getByText("@Anna Neu")).toBeTruthy();
    expect(container.textContent).toContain("@Ben");
    expect(container.innerHTML).not.toContain("qatlas-one:");
  });
});
