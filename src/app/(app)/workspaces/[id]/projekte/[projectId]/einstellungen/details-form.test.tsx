// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeDetailsAction, type DetailValues } from "../../actions";
import { ProjectDetailsForm } from "./details-form";

vi.mock("../../actions", () => ({
  changeDetailsAction: vi.fn(async () => null),
}));
afterEach(() => {
  cleanup();
  vi.mocked(changeDetailsAction).mockReset();
});

const stored: DetailValues = {
  statusId: "old",
  leadId: "",
  startDate: "",
  targetDate: "",
  color: "",
  description: "Text",
  links: [{ label: "Repo", url: "https://a.example" }],
};
const form = (version: number, details: DetailValues) => (
  <ProjectDetailsForm
    projectId="p"
    version={version}
    details={details}
    statuses={[
      { id: "old", name: "Alt (deaktiviert)" },
      { id: "new", name: "Neu" },
    ]}
    leads={[{ id: "u", name: "Anna" }]}
  />
);
const get = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(label, { exact: true });
const change = (label: string, value: string) =>
  fireEvent.change(get(label), { target: { value } });
const save = () =>
  act(async () => fireEvent.submit(get("Status").closest("form")!));
const sent = (call: number) =>
  vi.mocked(changeDetailsAction).mock.calls[call]![1];

describe("ProjectDetailsForm", () => {
  it("keeps a deactivated status of the project selectable and marked", () => {
    render(form(1, stored));
    const status = screen.getByLabelText<HTMLSelectElement>("Status");
    expect(status.value).toBe("old");
    expect(status.selectedOptions[0]!.textContent).toBe("Alt (deaktiviert)");
  });

  it("adds and removes links", async () => {
    render(form(1, stored));
    fireEvent.click(screen.getByText("Link hinzufügen"));
    change("Bezeichnung von Link 2", "Web");
    change("Adresse von Link 2", "https://b.example");
    fireEvent.click(screen.getByText("Link 1 entfernen"));
    await save();
    expect(sent(0).get("linkLabel.0")).toBe("Web");
    expect(sent(0).get("linkUrl.0")).toBe("https://b.example");
    expect(sent(0).has("linkUrl.1")).toBe(false);
  });

  it("keeps the input after a conflict and takes over what others changed", async () => {
    const view = render(form(1, stored));
    change("Status", "new");
    change("Leitung", "u");
    change("Beschreibung (Markdown)", "Mein Text");
    vi.mocked(changeDetailsAction).mockImplementation(async (_, data) => {
      view.rerender(
        form(2, { ...stored, targetDate: "2027-01-31", description: "Fremd" }),
      );
      return {
        tone: "error",
        message: "Konflikt.",
        conflict: true,
        entered: {
          ...stored,
          statusId: "new",
          leadId: "u",
          description: "Mein Text",
        },
        base: String(data.get("base")),
      };
    });
    await save();
    expect(get("Status").value).toBe("new");
    expect(get("Leitung").value).toBe("u");
    expect(get("Beschreibung (Markdown)").value).toBe("Mein Text");
    expect(get("Zieltermin").value).toBe("2027-01-31");
    expect(screen.getByRole("alert").textContent).toContain(
      "geändert wurde: Beschreibung.",
    );
    await save();
    expect(sent(1).get("version")).toBe("2");
    expect(sent(1).get("targetDate")).toBe("2027-01-31");
    expect(sent(1).get("statusId")).toBe("new");
  });

  it("previews the description without losing it", () => {
    render(form(1, stored));
    change("Beschreibung (Markdown)", "**fett**");
    fireEvent.click(screen.getByLabelText("Vorschau"));
    expect(document.querySelector("strong")!.textContent).toBe("fett");
    expect(get("Beschreibung (Markdown)").value).toBe("**fett**");
  });
});
