import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Actor, actorLabel } from "./actor";
import { Icon } from "./icons";
import { SaveMark } from "./save-state";
import { Status, statusMark } from "./status";

const account = { id: "1", name: "Anna Berg" };
/** The markup without classes: what is left does not depend on colour. */
const bare = (node: React.ReactElement) =>
  renderToStaticMarkup(node).replace(/ class="[^"]*"/g, "");

describe("marks", () => {
  it("names an agent by its token first, then the account", () => {
    expect(actorLabel({ type: "agent", tokenName: "Nachtlauf", account })).toBe(
      "Agent ‚Nachtlauf‘ für Anna Berg",
    );
    expect(
      actorLabel({ type: "account", tokenName: null, account: null }),
    ).toBe("Gelöschtes Konto");
  });

  it("never takes a guest for a member, whatever they call themselves", () => {
    const guest = (guestName: string) =>
      actorLabel({ type: "guest", tokenName: null, guestName });
    expect(guest(account.name)).toBe("Gast ‚Anna Berg‘");
    expect(guest("")).toBe("Gast");
  });

  it("tells person and agent apart without colour", () => {
    const person = bare(
      <Actor actor={{ type: "account", tokenName: null, account }} />,
    );
    const agent = bare(
      <Actor actor={{ type: "agent", tokenName: "N", account }} />,
    );
    expect(person).toContain(">AB<");
    expect(agent).toContain("<svg");
  });

  it("gives every status its own shape and its name", () => {
    const shapes = (["open", "done", "discarded"] as const).map((category) =>
      bare(<Status name="Gleich" category={category} />).replace(
        / data-category="\w+"/,
        "",
      ),
    );
    expect(new Set(shapes).size).toBe(3);
    expect(shapes[0]).toContain("Gleich");
  });

  it("gives every stage of the open statuses its own shape", () => {
    const shapes = (
      ["open", "active", "review", "done", "discarded"] as const
    ).map((mark) =>
      bare(<Status name="Gleich" category="open" mark={mark} />).replace(
        / data-mark="\w+"/,
        "",
      ),
    );
    expect(new Set(shapes).size).toBe(5);
  });

  it("shows a status as a label in its colour, sign included", () => {
    const label = renderToStaticMarkup(
      <Status name="Gleich" category="open" mark="active" color="pink" />,
    );
    expect(label).toContain("--status:var(--ink-pink)");
    expect(label).toContain("color:var(--ink-pink)");
    expect(label).not.toContain("text-accent");
    expect(
      renderToStaticMarkup(<Status name="Gleich" category="done" />),
    ).toContain("--status:var(--ink-green)");
  });

  it.each([
    [1, ["open"]],
    [2, ["open", "active"]],
    [3, ["open", "active", "review"]],
    [5, ["open", "active", "active", "active", "review"]],
  ])("marks %i open statuses by their order", (count, marks) => {
    const open = Array.from({ length: count }, (_, at) => ({
      id: `${at}`,
      active: true,
      category: "open" as const,
    }));
    const catalog = [
      { id: "old", active: false, category: "open" },
      ...open,
      { id: "done", active: true, category: "done" },
    ];
    expect(open.map(({ id }) => statusMark(catalog, id, "open"))).toEqual(
      marks,
    );
    expect(statusMark(catalog, "old", "open")).toBe("active");
    expect(statusMark(catalog, "done", "done")).toBe("done");
  });

  it("marks a status by its order in its own list", () => {
    const catalog = ["a1", "b1", "a2", "b2", "b3"].map((id) => ({
      id,
      listId: id[0],
      category: "open",
    }));
    expect(catalog.map(({ id }) => statusMark(catalog, id, "open"))).toEqual([
      ...["open", "open", "active", "active", "review"],
    ]);
  });

  it("says nothing about a save that goes well, and names a failed one", () => {
    for (const state of ["local", "saving", "confirmed"] as const) {
      expect(bare(<SaveMark state={state} />)).toContain(
        `<span data-save="${state}" hidden=""></span>`,
      );
    }
    expect(bare(<SaveMark state="failed" />)).toContain(
      "Speichern fehlgeschlagen",
    );
    expect(bare(<SaveMark />)).not.toContain("data-save");
  });

  it("hides icons from screen readers", () => {
    expect(bare(<Icon name="agent" />)).toContain('aria-hidden="true"');
  });
});
