import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RestoreForm } from "./page-version-forms";

vi.mock("./page-version-actions", () => ({
  restoreVersionAction: vi.fn(),
  saveVersionAction: vi.fn(),
}));

describe("RestoreForm", () => {
  it("asks first and says what stays and what comes back", () => {
    const shown = renderToStaticMarkup(
      <RestoreForm
        workspaceId="w"
        place={{ kind: "project", id: "p" }}
        pageId="s"
        number={3}
        revision={9}
        changes={["Die Seite behält den Typ „Plan“."]}
      />,
    );
    expect(shown).toMatch(/<details[^>]*><summary/);
    expect(shown).toContain("bleibt als Version erhalten");
    expect(shown).toContain("behält den Typ „Plan“");
    expect(shown).toContain('name="revision" value="9"');
    expect(shown).toContain('name="projectId" value="p"');
  });
});
