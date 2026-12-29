// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerInspectionAction,
  changeDepartureDaysAction,
  changeInspectionRuleAction,
  endInspectionAction,
} from "@/app/_ui/inspection/actions";
import { InspectionBars } from "@/app/_ui/inspection/bars";
import type { InspectionBar } from "@/lib/inspection/text";
import PersonalAreasPage from "./page";
import { RuleRows } from "./rules-form";
import { selectOf } from "@/app/_ui/select-test";

const saved = { tone: "info", message: "Gespeichert." } as const;
vi.mock("@/app/_ui/inspection/actions", () => ({
  answerInspectionAction: vi.fn(),
  changeInspectionRuleAction: vi.fn(),
  changeDepartureDaysAction: vi.fn(),
  endInspectionAction: vi.fn(),
  extendFormerAreaAction: vi.fn(),
}));
const mocks = vi.hoisted(() => ({
  loadInspections: vi.fn(),
  isOwner: true,
  hasTotp: true,
}));
vi.mock("@/app/_ui/inspection/data", () => ({
  loadInspections: mocks.loadInspections,
}));
vi.mock("@/lib/personal", () => ({
  listFormerAreas: async () => ({ status: "ok", areas: [] }),
  getDepartureDays: async () => 30,
}));
vi.mock("@/lib/permissions", () => ({
  hasWorkspacePermission: async () => mocks.isOwner,
}));
vi.mock("@/lib/auth/page", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/auth/instance-admin", () => ({
  hasConfirmedTotp: async () => mocks.hasTotp,
}));
vi.mock("@/app/(app)/own-workspaces", () => ({
  currentActor: async () => ({ accountId: "o" }),
  ownWorkspace: async () => ({ id: "w", name: "Hof", canManageMembers: true }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  notFound: () => {
    throw new Error("404");
  },
  redirect: (to: string) => {
    throw new Error(to);
  },
}));

type Settings = ComponentProps<typeof RuleRows>["settings"];
const settings: Settings = {
  rules: {
    access: "reason",
    second_person: "off",
    notify: "now",
    keep_months: "24",
    notice: "",
  },
  waiting: [],
};
const rows = (more: Partial<Settings> = {}, hasOpen = false) =>
  render(
    <RuleRows
      workspaceId="w"
      settings={{ ...settings, ...more }}
      timeZone="Europe/Berlin"
      hasOpen={hasOpen}
      departureDays={30}
    />,
  );
const press = (name: string, role = "button") =>
  act(async () => void fireEvent.click(screen.getByRole(role, { name })));

beforeEach(() => {
  mocks.isOwner = mocks.hasTotp = true;
  vi.mocked(changeInspectionRuleAction).mockResolvedValue(saved);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the rules", () => {
  it("get stricter at once", async () => {
    rows();
    await press("Zweite Person muss zustimmen", "switch");
    expect(changeInspectionRuleAction).toHaveBeenCalledWith("w", {
      second_person: "on",
    });
    fireEvent.change(selectOf(screen.getByLabelText("Protokoll aufbewahren")), {
      target: { value: "36" },
    });
    await act(async () => {});
    expect(changeInspectionRuleAction).toHaveBeenLastCalledWith("w", {
      keep_months: "36",
    });
    await press("Aus", "radio");
    expect(changeInspectionRuleAction).toHaveBeenLastCalledWith("w", {
      access: "off",
    });
  });

  it("save the time after the departure at once", async () => {
    vi.mocked(changeDepartureDaysAction).mockResolvedValue(saved);
    rows();
    await act(async () => {
      fireEvent.change(
        selectOf(screen.getByLabelText("Nach dem Ausscheiden")),
        {
          target: { value: "90" },
        },
      );
    });
    expect(changeDepartureDaysAction).toHaveBeenCalledWith("w", 90);
  });

  it("say before that a looser one waits and that all members hear of it", async () => {
    rows();
    await press("Nach dem Ende", "radio");
    expect(changeInspectionRuleAction).not.toHaveBeenCalled();
    const asked = screen.getByRole("dialog", { name: "Regel lockern" });
    expect(asked.textContent).toMatch(/erst in 7 Tagen.+alle Mitglieder/);
    await press("Vormerken");
    expect(changeInspectionRuleAction).toHaveBeenCalledWith("w", {
      notify: "after_end",
    });
  });

  it("show what waits, and take it back with the value that counts", async () => {
    rows({
      waiting: [
        { rule: "notify", value: "after_end", appliesAt: "2026-12-31T10:00Z" },
      ],
    });
    expect(
      screen.getByText("Vorgemerkt: Ab 31.12.2026 gilt „Nach dem Ende“."),
    ).toBeTruthy();
    // Chosen once more it still waits.
    await press("Nach dem Ende", "radio");
    expect(screen.queryByRole("dialog")).toBeNull();
    await press("Mitglied benachrichtigen: Vorgemerktes zurücknehmen");
    expect(changeInspectionRuleAction).toHaveBeenCalledWith("w", {
      notify: "now",
    });
  });

  it("warn before switching off ends what is open", async () => {
    rows({}, true);
    await press("Aus", "radio");
    expect(changeInspectionRuleAction).not.toHaveBeenCalled();
    await press("Ausschalten");
    expect(changeInspectionRuleAction).toHaveBeenCalledWith("w", {
      access: "off",
    });
  });
});

describe("the bars", () => {
  const bar = (
    id: string,
    actions: InspectionBar["actions"],
    isOwnOpen = false,
  ) => ({ id, isWaiting: false, title: id, detail: "", isOwnOpen, actions });

  it("do what their role in it allows", async () => {
    vi.mocked(endInspectionAction).mockResolvedValue(saved);
    vi.mocked(answerInspectionAction).mockResolvedValue(saved);
    render(
      <InspectionBars
        workspaceId="w"
        bars={[
          bar("mine", ["end"], true),
          bar("asked", ["agree", "decline"]),
          bar("other", []),
        ]}
      />,
    );
    const [mine, asked, other] = screen.getAllByRole("listitem");
    expect(within(mine!).getByRole("link").getAttribute("href")).toBe(
      "/workspaces/w/einsicht/mine",
    );
    expect(within(other!).queryByRole("button")).toBeNull();
    const click = (within_: HTMLElement, name: string) =>
      act(
        async () =>
          void fireEvent.click(within(within_).getByRole("button", { name })),
      );
    await click(mine!, "Zugriff beenden");
    expect(endInspectionAction).toHaveBeenCalledWith("mine");
    await click(asked!, "Zustimmen");
    await click(asked!, "Ablehnen");
    expect(answerInspectionAction).toHaveBeenNthCalledWith(1, "asked", true);
    expect(answerInspectionAction).toHaveBeenNthCalledWith(2, "asked", false);
  });
});

describe("the page", () => {
  const open = async (denied: string | null) => {
    mocks.loadInspections.mockResolvedValue({
      ...{ denied, settings, timeZone: "Europe/Berlin", bars: [] },
      opening: null,
      members: [],
    });
    const params = Promise.resolve({ id: "w" });
    render((await PersonalAreasPage({ params })) as ReactElement);
  };
  const rulesShown = () =>
    screen.queryByRole("heading", { name: "Eigener Hinweis" }) !== null;

  it("gives the rules to owners alone", async () => {
    await open(null);
    expect(rulesShown()).toBe(true);
    cleanup();
    mocks.isOwner = false;
    await open(null);
    expect(rulesShown()).toBe(false);
    expect(screen.getByRole("link", { name: "Protokoll" })).toBeTruthy();
    for (const denied of ["forbidden", "not_found", "instance_admin"]) {
      await expect(open(denied), denied).rejects.toThrow("404");
    }
  });

  it("tells an owner who runs the instance why it opens nothing and who can", async () => {
    await open("instance_admin");
    expect(rulesShown()).toBe(true);
    expect(screen.getByText(/ein zweiter Owner/).textContent).toContain(
      "ohne Instanz-Admin",
    );
    expect(screen.queryByRole("link", { name: "Protokoll" })).toBeNull();
  });

  it("leads to the second factor first", async () => {
    mocks.hasTotp = false;
    for (const denied of ["totp_required", "instance_admin"]) {
      await expect(open(denied), denied).rejects.toThrow("/konto/zwei-faktor");
    }
  });
});
