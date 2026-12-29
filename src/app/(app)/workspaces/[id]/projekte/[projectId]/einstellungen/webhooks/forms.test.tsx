// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changeWebhookAction,
  createWebhookAction,
  loadDeliveriesAction,
  testWebhookAction,
} from "./actions";
import type { DeliveryItem } from "./delivery-data";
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
  vi.useRealTimers();
  vi.resetAllMocks();
});

const webhook: WebhookView = {
  id: "w",
  url: "https://example.org/hook",
  events: ["task.created"],
  active: false,
  pauseReason: "failing",
  account: { id: "other", name: "Berta" },
  tokenName: null,
  version: 1,
  log: { items: [], next: null },
};
const list = (changes: Partial<WebhookView> = {}) => (
  <WebhookList
    projectId="p"
    selfId="me"
    webhooks={[{ ...webhook, ...changes }]}
  />
);
const address = () =>
  screen.getByLabelText<HTMLInputElement>("Adresse des Empfängers");
const box = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const submit = () =>
  act(async () => fireEvent.submit(address().closest("form")!));

describe("WebhookList", () => {
  it("says why a webhook is paused, whose rights it has and what a change does", () => {
    render(list());
    expect(screen.getByText(/der Empfänger antwortet nicht/)).toBeTruthy();
    expect(screen.getByText(/Rechten von Berta/)).toBeTruthy();
    expect(screen.getByText(/mit deinen Rechten/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Fortsetzen" })).toBeTruthy();
  });

  it("names the agent that set it up, and nothing for a person", () => {
    const view = render(list());
    expect(screen.queryByText(/Eingerichtet von/)).toBeNull();
    view.rerender(list({ tokenName: "Nachtlauf" }));
    expect(
      screen.getByText("Eingerichtet von Agent ‚Nachtlauf‘ für Berta"),
    ).toBeTruthy();
  });

  it("says nothing of a takeover to the own account", () => {
    render(list({ account: { id: "me", name: "Ich" } }));
    expect(screen.queryByText(/mit deinen Rechten/)).toBeNull();
  });

  it("keeps a refused change and saves it on the current version next time", async () => {
    const view = render(list());
    const entered = {
      url: "https://example.org/neu",
      events: ["comment.created" as const],
    };
    vi.mocked(changeWebhookAction).mockImplementation(async () => {
      view.rerender(list({ version: 2 }));
      return { tone: "error", message: "Geändert.", entered };
    });
    fireEvent.change(address(), { target: { value: entered.url } });
    fireEvent.click(box("Aufgabe angelegt"));
    fireEvent.click(box("Kommentar angelegt"));
    await submit();
    expect(address().value).toBe(entered.url);
    expect(box("Aufgabe angelegt").checked).toBe(false);
    expect(box("Kommentar angelegt").checked).toBe(true);

    await submit();
    const sent = vi.mocked(changeWebhookAction).mock.calls[1]![1];
    expect(sent.get("version")).toBe("2");
    expect(sent.getAll("events")).toEqual(["comment.created"]);
  });

  it("announces the result of a test after a few looks, then stops", async () => {
    vi.useFakeTimers();
    const sent: DeliveryItem = {
      id: "d",
      event: "Testnachricht",
      time: "jetzt",
      pending: true,
      failed: false,
      result: "Wartet",
      detail: "0 Versuche",
    };
    const done = {
      ...sent,
      pending: false,
      result: "Zugestellt",
      detail: "Antwortstatus 200",
    };
    const view = render(list());
    vi.mocked(testWebhookAction).mockImplementation(async () => {
      view.rerender(list({ log: { items: [sent], next: null } }));
      return sent;
    });
    vi.mocked(loadDeliveriesAction)
      .mockResolvedValueOnce({ items: [sent], next: null })
      .mockResolvedValue({ items: [done], next: null });
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: /Testnachricht/ })),
    );
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(loadDeliveriesAction).toHaveBeenCalledTimes(2);
    expect(
      screen.getByText("Testnachricht: Zugestellt. Antwortstatus 200"),
    ).toBeTruthy();
  });
});

describe("CreateWebhookForm", () => {
  it("shows a refusal at its input and keeps what was entered", async () => {
    vi.mocked(createWebhookAction).mockResolvedValue({
      tone: "error",
      message: "Nicht erlaubt.",
      field: "url",
      entered: { url: "http://10.0.0.1/", events: ["task.deleted"] },
    });
    render(<CreateWebhookForm projectId="p" />);
    fireEvent.change(address(), { target: { value: "http://10.0.0.1/" } });
    fireEvent.click(box("Aufgabe gelöscht"));
    await submit();
    expect(address().value).toBe("http://10.0.0.1/");
    expect(box("Aufgabe gelöscht").checked).toBe(true);
    expect(address().getAttribute("aria-invalid")).toBe("true");
    const described = address().getAttribute("aria-describedby")!;
    expect(document.getElementById(described)!.textContent).toContain(
      "Nicht erlaubt.",
    );
  });

  it("shows the secret of the new webhook with a way to copy it", async () => {
    vi.mocked(createWebhookAction).mockResolvedValue({
      tone: "info",
      message: "Webhook angelegt.",
      secret: "whsec_abc",
    });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<CreateWebhookForm projectId="p" />);
    await submit();
    expect(screen.getByTestId("new-secret").textContent).toBe("whsec_abc");
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Geheimnis kopieren" }),
      ),
    );
    expect(writeText).toHaveBeenCalledWith("whsec_abc");
    expect(screen.getByText("Kopiert.")).toBeTruthy();
    expect(address().value).toBe("");
    vi.unstubAllGlobals();
  });
});
