// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MarkdownField } from "./markdown-field";

vi.setConfig({ testTimeout: 30_000 });
afterEach(cleanup);

const loadTitles = async () => [];
const RICH = [
  "Ein  Absatz\nmit zwei Zeilen und <b>HTML</b>.",
  "* eins\n* [x] zwei",
  "|a|b|\n|-|-|\n|1|2|",
  "<div>roh</div>",
  "[weg]: https://a.example",
].join("\n\n");

const field = () => screen.getByRole("textbox", { name: "Beschreibung" });
const textarea = () => document.querySelector("textarea")!;
const editor = () =>
  vi.waitFor(
    () => {
      const found = document.querySelector<HTMLElement & { editor: never }>(
        ".ProseMirror",
      );
      expect(found).not.toBeNull();
      return found!.editor as import("@tiptap/core").Editor;
    },
    { timeout: 20_000 },
  );
/** Long enough for everything an editor does after it appears. */
const settle = () => act(() => new Promise((done) => setTimeout(done, 100)));

function Controlled({
  start,
  onChange,
}: {
  start: string;
  onChange: (value: string) => void;
}) {
  const [value, setValue] = useState(start);
  return (
    <>
      <MarkdownField
        name="description"
        label="Beschreibung"
        value={value}
        onChange={(next) => {
          onChange(next);
          setValue(next);
        }}
        maxLength={1000}
        loadTitles={loadTitles}
      />
      <button type="button" onClick={() => setValue("Von außen")}>
        Ersetzen
      </button>
      <button type="button" onClick={() => setValue("")}>
        Leeren
      </button>
    </>
  );
}

describe("MarkdownField", () => {
  it("is a plain text field of the same name without the editor", () => {
    const html = renderToStaticMarkup(
      <MarkdownField
        name="description"
        label="Beschreibung"
        defaultValue="**a**"
        maxLength={10}
        loadTitles={loadTitles}
      />,
    );
    expect(html).toMatch(/<textarea[^>]*name="description"[^>]*>\*\*a\*\*</);
    expect(html).not.toContain("hidden");
    expect(html).not.toContain("ProseMirror");
  });

  it("has a frame that stays, except for a text that is part of a page", async () => {
    const show = (plain: boolean) => (
      <MarkdownField
        name="description"
        label="Beschreibung"
        maxLength={10}
        plain={plain}
        loadTitles={loadTitles}
      />
    );
    render(show(false));
    await editor();
    expect(document.querySelector(".quiet-text")).toBeNull();
    cleanup();
    render(show(true));
    const { view } = await editor();
    expect(view.dom.closest(".quiet-text")).toBeTruthy();
    expect(textarea().className).toContain("quiet-text");
  });

  it.each([RICH, "", "::blank", "Text\n"])(
    "keeps every character of a text that nobody changes: %j",
    async (start) => {
      const onChange = vi.fn();
      render(<Controlled start={start} onChange={onChange} />);
      await editor();
      await settle();
      fireEvent.click(screen.getByText("Als Markdown schreiben"));
      expect(textarea().value).toBe(start);
      expect(document.activeElement).toBe(textarea());
      fireEvent.click(screen.getByText("Mit Editor schreiben"));
      const written = await editor();
      await settle();
      expect(document.activeElement).toBe(written.view.dom);
      expect(textarea().value).toBe(start);
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("changes only the line that was written in", async () => {
    const onChange = vi.fn();
    render(<Controlled start={RICH} onChange={onChange} />);
    const written = await editor();
    await settle();
    let at = 0;
    written.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === "eins") at = pos + node.nodeSize;
    });
    act(() => void written.commands.insertContentAt(at, " mehr"));
    expect(textarea().value).toBe(RICH.replace("eins", "eins mehr"));
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("is empty again once everything written is removed", async () => {
    render(<Controlled start="" onChange={() => {}} />);
    const written = await editor();
    await settle();
    act(() => void written.commands.insertContent("a"));
    expect(textarea().value).toBe("a");
    act(() => void written.commands.clearContent(true));
    expect(textarea().value).toBe("");
  });

  it("takes over a value that was replaced, and keeps the editor otherwise", async () => {
    render(<Controlled start="Alt" onChange={() => {}} />);
    const first = await editor();
    await settle();
    act(() => void first.commands.insertContentAt(1, "Ganz "));
    expect(await editor()).toBe(first);
    fireEvent.click(screen.getByText("Ersetzen"));
    await vi.waitFor(() => expect(field().textContent).toBe("Von außen"));
    fireEvent.click(screen.getByText("Leeren"));
    await vi.waitFor(() => expect(field().textContent).toBe(""));
    expect(textarea().value).toBe("");
  });

  it("shows in the editor what was written as Markdown", async () => {
    render(<Controlled start="Alt" onChange={() => {}} />);
    await editor();
    fireEvent.click(screen.getByText("Als Markdown schreiben"));
    fireEvent.change(textarea(), { target: { value: "## Neu" } });
    fireEvent.click(screen.getByText("Mit Editor schreiben"));
    const written = await editor();
    expect(written.state.doc.firstChild!.type.name).toBe("heading");
    expect(textarea().value).toBe("## Neu");
    expect(textarea().hidden).toBe(true);
  });

  it("submits what was written in the editor with its form", async () => {
    render(
      <form aria-label="Neu">
        <MarkdownField
          name="description"
          label="Beschreibung"
          defaultValue=""
          maxLength={1000}
          loadTitles={loadTitles}
        />
      </form>,
    );
    const written = await editor();
    act(() => void written.commands.insertContent("Hallo"));
    const form = screen.getByRole("form") as HTMLFormElement;
    expect(new FormData(form).get("description")).toBe("Hallo");
  });
});
