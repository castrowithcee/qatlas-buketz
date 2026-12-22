import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Actor, actorLabel } from "./actor";
import { Icon } from "./icons";
import { SaveMark } from "./save-state";
import { Status } from "./status";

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

  it("tells the three save states apart by text", () => {
    expect(bare(<SaveMark state="local" />)).toContain("Lokal gespeichert");
    expect(bare(<SaveMark state="confirmed" />)).toContain(
      "Vom Server bestätigt",
    );
    expect(bare(<SaveMark state="failed" />)).toContain(
      "Speichern fehlgeschlagen",
    );
    expect(bare(<SaveMark />)).toBe('<span role="status"></span>');
  });

  it("hides icons from screen readers", () => {
    expect(bare(<Icon name="agent" />)).toContain('aria-hidden="true"');
  });
});
