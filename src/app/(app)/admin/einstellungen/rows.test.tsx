// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  changeInstanceSetting,
  readInstanceSetting,
} from "@/lib/instance-settings";
import { changeReleaseCheckAction } from "./actions";
import { SwitchRow, WindowRow } from "./rows";

vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/auth/page", () => ({
  requireInstanceAdmin: async () => ({ user: { id: "admin" } }),
}));
vi.mock("@/lib/instance-settings", () => ({
  changeInstanceSetting: vi.fn(),
  readInstanceSetting: vi.fn(),
}));

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.setAttribute("open", "");
  };
});
beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const row = (on: boolean, version: string) => (
  <ul>
    <SwitchRow
      title="Nach neuen Versionen suchen"
      name="enabled"
      on={on}
      version={version}
      change={changeReleaseCheckAction}
      hint="GitHub sieht dabei die Internetadresse des Servers."
    />
  </ul>
);
const toggle = () =>
  screen.getByRole("switch", { name: "Nach neuen Versionen suchen" });
const press = () => act(async () => fireEvent.click(toggle()));
const sent = () =>
  vi.mocked(changeInstanceSetting).mock.calls.map((call) => call.slice(1, 4));

it("says what is sent and sends the opposite of what is stored", async () => {
  vi.mocked(changeInstanceSetting).mockResolvedValue({
    status: "changed",
  } as never);
  const { rerender } = render(row(true, "1"));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(
    document.getElementById(toggle().getAttribute("aria-describedby")!)!
      .textContent,
  ).toContain("Internetadresse des Servers");
  await press();
  rerender(row(false, "2"));
  await press();

  expect(sent()).toEqual([
    ["release_check.enabled", false, "1"],
    ["release_check.enabled", true, "2"],
  ]);
  expect(screen.getByRole("status").textContent).toBe("Gespeichert.");
});

it("names what is stored after a conflict and follows it", async () => {
  vi.mocked(changeInstanceSetting).mockResolvedValue({
    status: "conflict",
  } as never);
  vi.mocked(readInstanceSetting).mockResolvedValue({
    value: false,
    version: "2",
  } as never);
  const { rerender } = render(row(true, "1"));
  await press();
  rerender(row(false, "2"));

  expect(screen.getByRole("alert").textContent).toContain(
    "Gespeichert ist: aus.",
  );
  expect(toggle().getAttribute("aria-checked")).toBe("false");
});

it("opens the form of a setting in a window", () => {
  render(
    <ul>
      <WindowRow title="Anfragen" window="Grenzen für Anfragen" hint="600">
        <input aria-label="Grenze" />
      </WindowRow>
    </ul>,
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Anfragen ändern" }));
  expect(
    screen.getByRole("dialog", { name: "Grenzen für Anfragen" }),
  ).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Grenze" })).toBeTruthy();
});
