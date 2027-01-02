// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveRuleAction, setRuleActiveAction } from "./actions";
import type { RuleData } from "./rule-data";
import { RuleScreen } from "./rule-screen";
import { ruleFields } from "./sentence";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({
  loadRunsAction: vi.fn(),
  removeRuleAction: vi.fn(),
  saveRuleAction: vi.fn(),
  setRuleActiveAction: vi.fn(),
}));
vi.mock("@/app/_ui/place-action", () => ({
  PlaceAction: ({ children }: { children: React.ReactNode }) => children,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const data: RuleData = {
  rules: [
    {
      id: "r",
      version: 1,
      active: false,
      account: { id: "other", name: "Tarek" },
      tokenName: null,
      trigger: { type: "task.created" },
      action: { type: "notify", accountId: null },
      when: "Aufgabe angelegt",
      then: "Zuständige Person benachrichtigen",
      halted: null,
      last: "Noch nicht ausgeführt",
    },
  ],
  workflows: [],
  choices: {
    fields: ruleFields({
      statuses: [],
      types: [],
      labels: [],
      people: [],
      peopleAt: { placeIds: [] },
      custom: [],
    }),
    projects: [{ id: "p", name: "P" }],
    people: [],
    peopleScope: { kind: "viewers", at: { placeIds: [] } },
    webhooks: [],
  },
};
const view = (shown: RuleData | null) => (
  <RuleScreen
    workspaceId="w"
    projectId="p"
    selfId="me"
    archived={false}
    data={shown}
  />
);
const click = (element: HTMLElement) =>
  act(async () => void fireEvent.click(element));
const choose = (name: string, value: string) =>
  fireEvent.change(selectOf(screen.getByRole("combobox", { name })), {
    target: { value },
  });

describe("RuleScreen", () => {
  it("shows a rule switched off by hand without an error and says whose it is now", async () => {
    vi.mocked(setRuleActiveAction).mockResolvedValue(null);
    render(view(data));
    expect(screen.getByText(/Ausgeschaltet\./)).toBeTruthy();
    expect(screen.queryByText(/Angehalten/)).toBeNull();
    await click(screen.getByRole("switch"));
    expect(setRuleActiveAction).toHaveBeenCalledWith("p", "r", 1, true);
    expect(
      screen.getByText("Regel handelt jetzt mit deinen Rechten"),
    ).toBeTruthy();
  });

  it("names the agent that set a rule up", () => {
    const [rule] = data.rules;
    render(view({ ...data, rules: [{ ...rule!, tokenName: "Nachtlauf" }] }));
    expect(
      screen.getByText("Eingerichtet von Agent ‚Nachtlauf‘ für Tarek"),
    ).toBeTruthy();
  });

  it("shows what is no rule without a way to change it", async () => {
    vi.mocked(setRuleActiveAction).mockResolvedValue(null);
    const entry = {
      ...{ version: 1, active: true, tokenName: null, halted: null },
      ...{ account: { id: "me", name: "Jonas" }, last: "Nie" },
    };
    render(
      view({
        ...data,
        rules: [],
        workflows: [
          { ...entry, id: "a", name: "Nachfassen", published: true },
          { ...entry, id: "b", active: false, name: "", published: false },
        ],
      }),
    );
    expect(screen.getByText("Nachfassen")).toBeTruthy();
    expect(screen.getByText("Workflow ohne Namen")).toBeTruthy();
    expect(screen.getByText(/Noch nicht veröffentlicht\./)).toBeTruthy();
    await click(screen.getByRole("switch"));
    expect(setRuleActiveAction).toHaveBeenCalledWith("p", "a", 1, false);
    await click(
      screen.getByRole("button", { name: "Aktionen für Regel: Nachfassen" }),
    );
    expect(screen.queryByText("Bearbeiten")).toBeNull();
    expect(screen.getAllByText("Löschen").length).toBeGreaterThan(0);
  });

  it("keeps the input of an open window when the right goes away", async () => {
    vi.mocked(saveRuleAction).mockResolvedValue({
      status: "refused",
      message: "Nicht mehr erlaubt.",
    });
    const shown = render(view(data));
    await click(screen.getByRole("button", { name: "Regel" }));
    choose("Dann", "create_task");
    fireEvent.change(screen.getByLabelText("Name der Aufgabe"), {
      target: { value: "Bleibt" },
    });
    shown.rerender(view(null));
    await act(
      async () =>
        void fireEvent.submit(
          screen.getByLabelText("Name der Aufgabe").closest("form")!,
        ),
    );
    expect(screen.getByText("Nicht mehr erlaubt.")).toBeTruthy();
    expect(
      screen.getByLabelText<HTMLInputElement>("Name der Aufgabe").value,
    ).toBe("Bleibt");
  });

  it("does not let a webhook action be saved without a webhook", async () => {
    render(view(data));
    await click(screen.getByRole("button", { name: "Regel" }));
    choose("Dann", "call_webhook");
    expect(
      screen.queryByRole("button", { name: "Anlegen", hidden: true }),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Webhooks", hidden: true }),
    ).toBeTruthy();
  });
});
