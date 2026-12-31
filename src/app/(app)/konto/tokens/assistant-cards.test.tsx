// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { endConnectionAction } from "./actions";
import { AssistantCards, type CardProvider } from "./assistant-cards";

vi.mock("./actions", () => ({ endConnectionAction: vi.fn() }));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const address = "https://qatlas-one.example/mcp";
const card = (key: string, changed: Partial<CardProvider> = {}) => ({
  ...{ key, connectionIds: [], used: "nie" },
  ...{ blockedHere: false, offered: true },
  ...changed,
});
const show = (
  providers = [card("claude"), card("chatgpt")],
  reach: Parameters<typeof AssistantCards>[0]["reach"] = { status: "yes" },
) => render(<AssistantCards {...{ address, providers, reach }} />);
const open = (name: string) =>
  fireEvent.click(
    screen.getByRole("button", { name: `Mit ${name} verbinden` }),
  );
const dialog = () => screen.getByRole("dialog");

describe("the cards", () => {
  it("tell what is connected, and end a single connection after asking", async () => {
    vi.mocked(endConnectionAction).mockResolvedValue({
      tone: "info",
      message: "Verbindung getrennt.",
    });
    show([
      card("claude", { connectionIds: ["c"], used: "gestern" }),
      card("chatgpt", { connectionIds: ["a", "b"], used: "heute" }),
    ]);
    const [claude, chatgpt] = screen.getAllByRole("listitem");
    expect(claude!.textContent).toContain(
      "Verbunden, zuletzt genutzt: gestern",
    );
    expect(chatgpt!.textContent).toContain("2 Verbindungen");
    // Which of several is meant, the list below says.
    expect(
      within(chatgpt!).queryByRole("button", { name: /trennen/ }),
    ).toBeNull();
    // Further devices can be connected.
    expect(screen.getAllByRole("button", { name: /verbinden$/ })).toHaveLength(
      2,
    );
    fireEvent.click(
      within(claude!).getByRole("button", { name: /Verbindung trennen/ }),
    );
    await act(async () => {
      fireEvent.click(
        within(dialog()).getByRole("button", { name: "Trennen" }),
      );
    });
    expect(endConnectionAction).toHaveBeenCalledWith("c");
    expect(document.body.textContent).toContain("Verbindung getrennt.");
  });

  it("say where the workspace does not allow it, and offer it where another one does", () => {
    show([
      card("claude", { blockedHere: true }),
      card("chatgpt", { blockedHere: true, offered: false }),
    ]);
    expect(
      screen.getAllByText("In diesem Workspace nicht erlaubt."),
    ).toHaveLength(2);
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Mit Claude verbinden"]);
  });
});

describe("the dialog", () => {
  it("leads to Claude with the form filled in, and gives the command for Claude Code", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    show();
    open("Claude");
    const link = within(dialog()).getByRole("link", { name: "Claude öffnen" });
    const query =
      "?modal=add-custom-connector&connectorName=Qatlas One&connectorUrl=https%3A%2F%2Fqatlas-one.example%2Fmcp";
    expect(link.getAttribute("href")).toBe(
      `https://claude.ai/customize/connectors${query}`,
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(
      within(dialog())
        .getByRole("link", { name: "in der Verwaltung von Claude" })
        .getAttribute("href"),
    ).toBe(`https://claude.ai/admin-settings/connectors${query}`);
    await act(async () => {
      fireEvent.click(
        within(dialog()).getByRole("button", { name: "Befehl kopieren" }),
      );
    });
    expect(writeText).toHaveBeenCalledWith(
      `claude mcp add --transport http qatlas-one ${address}`,
    );
  });

  it("shows the steps for ChatGPT with the address to copy", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    show();
    open("ChatGPT");
    expect(within(dialog()).getAllByRole("listitem")).toHaveLength(3);
    expect(dialog().textContent).toContain("von deinem Tarif");
    await act(async () => {
      fireEvent.click(
        within(dialog()).getByRole("button", { name: "Adresse kopieren" }),
      );
    });
    expect(writeText).toHaveBeenCalledWith(address);
  });

  it("says why it cannot work instead of how, and keeps Claude Code", () => {
    show(undefined, { status: "no", reason: "Die Instanz läuft ohne HTTPS." });
    open("Claude");
    expect(dialog().textContent).toContain("ohne HTTPS");
    expect(within(dialog()).queryByRole("link")).toBeNull();
    expect(within(dialog()).queryByRole("list")).toBeNull();
    expect(dialog().textContent).toContain("claude mcp add");
  });

  it("warns before the steps where the address looks private from here", () => {
    show(undefined, { status: "doubtful" });
    open("ChatGPT");
    expect(dialog().textContent).toContain("privates Netz");
    expect(within(dialog()).getAllByRole("listitem")).toHaveLength(3);
  });
});
