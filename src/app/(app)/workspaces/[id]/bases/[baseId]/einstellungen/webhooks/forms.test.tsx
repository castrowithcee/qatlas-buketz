// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeWebhookAction, createWebhookAction } from "./actions";
import { CreateWebhookForm, WebhookList, type WebhookView } from "./forms";

vi.mock("./actions", () => ({
  changeWebhookAction: vi.fn(),
  createWebhookAction: vi.fn(),
  loadDeliveriesAction: vi.fn(),
  removeWebhookAction: vi.fn(),
  setActiveAction: vi.fn(),
  testWebhookAction: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const choices = {
  tables: [{ id: "t1", name: "Weine" }],
  trashed: { t2: "Lager" },
};
const webhook: WebhookView = {
  id: "w",
  url: "https://example.org/hook",
  events: ["entry.created"],
  tableIds: ["t1", "t2", "t3"],
  active: false,
  pauseReason: "access_lost",
  account: { id: "me", name: "Ich" },
  tokenName: null,
  version: 1,
  log: { items: [], next: null },
};
const list = (changes: Partial<WebhookView> = {}) => (
  <WebhookList
    baseId="b"
    choices={choices}
    selfId="me"
    webhooks={[{ ...webhook, ...changes }]}
  />
);
const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const submit = () =>
  act(async () =>
    fireEvent.submit(
      screen.getByLabelText("Adresse des Empfängers").closest("form")!,
    ),
  );

describe("webhooks of a base", () => {
  it("keeps tables of the trash in the choice and names them", async () => {
    render(list());
    expect(screen.getByText(/die Base nicht mehr verwalten/)).toBeTruthy();
    expect(
      screen.getByText(
        "Tabellen: Weine, Lager (im Papierkorb), Tabelle im Papierkorb",
      ),
    ).toBeTruthy();
    expect(box("Lager (im Papierkorb)").checked).toBe(true);
    await submit();
    const sent = vi.mocked(changeWebhookAction).mock.calls[0]![1];
    expect(sent.get("tables")).toBe("some");
    expect(sent.getAll("tableIds")).toEqual(["t1", "t2", "t3"]);
  });

  it("says that a webhook without a table reports nothing", () => {
    render(list({ tableIds: [] }));
    expect(screen.getByText(/meldet der Webhook nichts mehr/)).toBeTruthy();
  });

  it("starts with all tables and offers none of the trash", async () => {
    vi.mocked(createWebhookAction).mockResolvedValue({
      tone: "info",
      message: "Webhook angelegt.",
      secret: "whsec_abc",
    });
    render(<CreateWebhookForm baseId="b" choices={choices} />);
    expect(box("Alle Tabellen").checked).toBe(true);
    expect(screen.queryByLabelText(/Papierkorb/)).toBeNull();
    fireEvent.click(box("Eintrag kommentiert"));
    await submit();
    const sent = vi.mocked(createWebhookAction).mock.calls[0]![1];
    expect(sent.get("baseId")).toBe("b");
    expect(sent.get("tables")).toBe("all");
    expect(sent.getAll("events")).toEqual(["entry.commented"]);
    expect(screen.getByTestId("new-secret").textContent).toBe("whsec_abc");
  });
});
