// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BaseEntry } from "@/lib/bases";
import { replaced, resetAddress } from "./test-address";
import {
  answerFetch,
  entryOf,
  fieldOf,
  held,
  resetHeld,
  table,
} from "./test-table";
import {
  countWithoutAccountAction,
  deleteWithoutAccountAction,
} from "./without-account-actions";
import { dateInputOf } from "@/app/_ui/date-test";
import { selectOf } from "@/app/_ui/select-test";

const tipped = (text: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[data-tip="${text}"]`);

vi.mock("./without-account-actions", () => ({
  countWithoutAccountAction: vi.fn(),
  deleteWithoutAccountAction: vi.fn(),
}));
vi.mock("../../../entry-actions", () => ({}));
vi.mock("next/navigation", () => import("./test-address"));
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges: () => ({ refreshed() {}, stop() {} }),
}));

beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  resetAddress();
  vi.stubGlobal("fetch", answerFetch);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const app = { id: "a", name: "Weinprobe" };
const theirs = (id: string, from: typeof app | null = app) =>
  entryOf(id, {}, { withoutAccount: { app: from } });
const some = { hasSome: true, isOnly: false };
const only = { hasSome: true, isOnly: true };
const toggle = () =>
  screen.queryByRole("button", { name: "Ohne Konto erfasst" });
const SIGN = /Titel 1.*Ohne Konto erfasst/;

describe("entries that were added without an account", () => {
  it.each(["table", "list", "gallery"] as const)(
    "carry a sign with its meaning in a %s",
    (presentation) => {
      render(
        table([], [theirs("1"), entryOf("2")], {
          options: {},
          presentation,
        }),
      );
      const [first] = screen.getAllByRole("button", { name: SIGN });
      expect(tipped("Ohne Konto erfasst", first)).toBeTruthy();
      expect(
        screen.queryByRole("button", { name: /Titel 2.*Ohne Konto/ }),
      ).toBeNull();
    },
  );

  it("name their app when they are open, as long as there is one", () => {
    const open = (entry: BaseEntry) => render(table([], [entry], { entry }));
    resetAddress();
    window.history.replaceState(null, "", "/?eintrag=1");
    open(theirs("1"));
    expect(
      screen.getByText("Ohne Konto erfasst über die App „Weinprobe“"),
    ).toBeTruthy();
    cleanup();
    open(theirs("1", null));
    expect(screen.getByText("Ohne Konto erfasst")).toBeTruthy();
  });

  it("can be chosen where there are any, which the address then says", () => {
    render(table([], [entryOf("2")]));
    expect(toggle()).toBeNull();
    cleanup();
    // One that has just come in.
    render(table([], [theirs("1")]));
    expect(toggle()).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/?gruppe=x");
    render(table([], [entryOf("2")], { withoutAccount: some }));
    expect(toggle()!.getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("button", { name: /löschen/ })).toBeNull();
    fireEvent.click(toggle()!);
    expect(replaced).toEqual(["/?gruppe=x&ohne-konto=1"]);
    cleanup();
    window.history.replaceState(null, "", "/?gruppe=x&ohne-konto=1");
    render(table([], [], { withoutAccount: { hasSome: false, isOnly: true } }));
    expect(screen.getByText("Keine Einträge ohne Konto")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Filter entfernen" }),
    ).toBeNull();
    fireEvent.click(toggle()!);
    expect(replaced.at(-1)).toBe("/?gruppe=x");
  });

  it("are asked for alone, with their sums", async () => {
    held.summary = { all: {}, groups: [] };
    render(
      table([fieldOf("number")], [theirs("1")], {
        options: { summaries: { number: "sum" } },
        withoutAccount: only,
      }),
    );
    await waitFor(() => expect(held.asked).not.toHaveLength(0));
    for (const address of held.asked) {
      expect(address).toContain("ohne-konto=1");
    }
  });
});

describe("deleting them together", () => {
  const button = (name: string | RegExp) =>
    screen.getByRole("button", { name });
  const press = async (name: string | RegExp) =>
    act(async () => void fireEvent.click(button(name)));
  const counted = (count: number) =>
    vi.mocked(countWithoutAccountAction).mockResolvedValue({
      ...{ status: "ok", count, until: "u" },
      apps: [
        { app, count },
        { app: null, count: 1 },
      ],
    });
  const show = async () => {
    render(table([], [theirs("1")], { withoutAccount: only }));
    await press("Gesammelt löschen");
  };
  const said = () =>
    within(screen.getByRole("dialog")).getByRole("status").textContent;

  it("is only there for whoever edits the base", () => {
    render(table([], [theirs("1")], { withoutAccount: only, canEdit: false }));
    expect(toggle()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /löschen/ })).toBeNull();
  });

  it("counts them for the app and the time before it asks", async () => {
    counted(1_200);
    await show();
    expect(countWithoutAccountAction).toHaveBeenLastCalledWith(
      ...[{ workspaceId: "w", baseId: "b", tableId: "t" }, {}],
    );
    expect(said()).toContain("1.200 Einträge kommen in den Papierkorb");
    // The room that is kept for this line is not read out.
    expect(
      screen
        .getByText(/^1\.000\.000 Einträge kommen/)
        .getAttribute("aria-hidden"),
    ).toBe("true");
    counted(1);
    await act(async () => {
      fireEvent.change(
        selectOf(screen.getByRole("combobox", { name: "App" })),
        {
          target: { value: "a" },
        },
      );
    });
    const before = Date.now() - 3_600_000;
    await act(async () => {
      fireEvent.change(
        selectOf(screen.getByRole("combobox", { name: "Zeitraum" })),
        {
          target: { value: "hour" },
        },
      );
    });
    const [, query] = vi.mocked(countWithoutAccountAction).mock.lastCall!;
    expect(query.appId).toBe("a");
    expect(Date.parse(query.since!)).toBeGreaterThanOrEqual(before);
    expect(button("1 Eintrag löschen")).toBeTruthy();

    // Without a time there is nothing to count yet.
    vi.mocked(countWithoutAccountAction).mockClear();
    await act(async () => {
      fireEvent.change(
        selectOf(screen.getByRole("combobox", { name: "Zeitraum" })),
        {
          target: { value: "from" },
        },
      );
    });
    expect(countWithoutAccountAction).not.toHaveBeenCalled();
    expect(button("Löschen").hasAttribute("disabled")).toBe(true);
    counted(0);
    await act(async () => {
      fireEvent.change(dateInputOf(screen.getByLabelText("Erfasst ab")), {
        target: { value: "2026-01-02T10:00" },
      });
    });
    expect(said()).toBe("Dafür gibt es keine Einträge.");
    expect(button("Löschen").hasAttribute("disabled")).toBe(true);

    // Something that is no time does not leave the one before in force.
    counted(3);
    const from = screen.getByRole("combobox", { name: "Erfasst ab" });
    const enter = async (text: string) => {
      fireEvent.click(from);
      const typed = screen.getByLabelText("Datum und Uhrzeit eintippen");
      fireEvent.change(typed, { target: { value: text } });
      await act(async () => button("Abbrechen").focus());
    };
    await enter("2.1.2026 9:00");
    expect(button("3 Einträge löschen").hasAttribute("disabled")).toBe(false);
    await enter("31.2. 9:00");
    expect(button("Löschen").hasAttribute("disabled")).toBe(true);
  });

  it("goes on part by part up to what was counted, and leads to the trash", async () => {
    counted(700);
    let next: (part: { count: number; more: boolean }) => void = () => {};
    vi.mocked(deleteWithoutAccountAction).mockImplementation(
      () =>
        new Promise((resolve) => {
          next = (part) => resolve({ status: "deleted", ...part });
        }),
    );
    await show();
    await press("700 Einträge löschen");
    expect(said()).toBe("0 von 700 Einträge gelöscht");
    await act(async () => next({ count: 500, more: true }));
    expect(said()).toBe("500 von 700 Einträge gelöscht");
    expect(screen.getByRole("progressbar").getAttribute("value")).toBe("500");
    await act(async () => next({ count: 200, more: false }));
    expect(said()).toBe("700 Einträge liegen jetzt im Papierkorb.");
    expect(document.activeElement).toBe(button("Fertig"));
    expect(
      screen.getByRole("link", { name: "Zum Papierkorb" }).getAttribute("href"),
    ).toBe("/papierkorb?ort=b");
    expect(vi.mocked(deleteWithoutAccountAction).mock.calls).toEqual(
      Array(2).fill([expect.anything(), { until: "u" }]),
    );
  });

  it.each([
    [{ status: "deleted", count: 0, more: true }, /von anderen geändert/],
    [{ status: "refused", message: "Die Base ist gesperrt." }, /gesperrt/],
    [null, /nicht geantwortet/],
  ] as const)("stops and says why: %o", async (part, why) => {
    counted(700);
    const answer = vi.mocked(deleteWithoutAccountAction);
    answer.mockResolvedValueOnce({ status: "deleted", count: 500, more: true });
    if (part) answer.mockResolvedValueOnce(part);
    else answer.mockRejectedValueOnce(new Error("offline"));
    await show();
    await press("700 Einträge löschen");
    expect(answer).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert").textContent).toMatch(why);
    expect(said()).toBe("500 Einträge liegen jetzt im Papierkorb.");
  });

  it("can be stopped after a part", async () => {
    counted(700);
    let next = () => {};
    vi.mocked(deleteWithoutAccountAction).mockImplementation(
      () =>
        new Promise((resolve) => {
          next = () => resolve({ status: "deleted", count: 500, more: true });
        }),
    );
    await show();
    await press("700 Einträge löschen");
    await press("Anhalten");
    await act(async () => next());
    expect(deleteWithoutAccountAction).toHaveBeenCalledOnce();
    expect(said()).toContain("Der Rest ist noch da.");
  });
});
