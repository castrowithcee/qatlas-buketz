// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linksText } from "./link-text";
import { saveSettingAction } from "./place-setting-actions";
import { LinksSetting, SelectSetting, TextSetting } from "./setting";
import { takeOwnTexts } from "./own-text";
import { dropUnsent, projectKey } from "./use-save";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./place-setting-actions", () => ({ saveSettingAction: vi.fn() }));

const place = {
  accountId: "a",
  place: { kind: "project" as const, id: "p" },
  version: 1,
};
const saving = vi.mocked(saveSettingAction);
const sent = (call = 0) => Object.fromEntries(saving.mock.calls[call]![1]);

beforeEach(() => {
  saving.mockReset();
  saving.mockImplementation(async (_, form) => ({
    status: "saved",
    value: String(form.get("value")),
    version: 2,
  }));
});
afterEach(() => {
  cleanup();
  dropUnsent();
});

describe("a text", () => {
  const show = (value = "Alt") => (
    <TextSetting
      {...place}
      setting="name"
      label="Name"
      value={value}
      required
    />
  );
  const input = () => screen.getByLabelText<HTMLInputElement>("Name");
  const type = (value: string) =>
    fireEvent.change(input(), { target: { value } });
  const leave = () => act(async () => fireEvent.blur(input()));

  it("is saved on leaving it, with what it was based on, and only once", async () => {
    render(show());
    type("Neu");
    expect(saving).not.toHaveBeenCalled();
    await leave();
    expect(sent()).toEqual({
      projectId: "p",
      setting: "name",
      value: "Neu",
      base: "Alt",
    });
    await leave();
    expect(saving).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Erneut senden" })).toBeNull();
  });

  it("of several lines has no frame while nobody writes, and invites to it", () => {
    render(show());
    expect(input().className).not.toContain("quiet-text");
    cleanup();
    render(
      <TextSetting
        {...place}
        setting="description"
        label="Beschreibung"
        lines={4}
        value=""
        placeholder="Tippe hier."
      />,
    );
    const text = screen.getByPlaceholderText("Tippe hier.");
    expect(text.className).toContain("quiet-text");
    expect(text.className).not.toContain("border-control");
  });

  it("is taken back with Escape, and an empty one that has to be there on leaving", async () => {
    render(show());
    type("Neu");
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(input().value).toBe("Alt");
    type("");
    await leave();
    expect(input().value).toBe("Alt");
    expect(saving).not.toHaveBeenCalled();
  });

  it("stays with the reason after a refusal and is not sent again by itself", async () => {
    saving.mockResolvedValue({
      status: "refused",
      message: "Zu lang.",
      entered: "Neu",
    });
    render(show());
    type("Neu");
    await leave();
    expect(screen.getByRole("alert").textContent).toContain("Zu lang.");
    expect(input().value).toBe("Neu");
    await leave();
    expect(saving).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    expect(input().value).toBe("Alt");
  });

  it("hands a refused text over when the place gets lost", async () => {
    saving.mockResolvedValue({ status: "refused", message: "x", entered: "" });
    render(show("Alter Name"));
    type("Alter Name neu");
    await leave();
    cleanup();
    expect(takeOwnTexts(projectKey("a", "p"))).toEqual([
      { label: "Name", text: "neu" },
    ]);
  });

  it("shows both values when somebody else changed it", async () => {
    saving.mockResolvedValueOnce({
      status: "refused",
      message: "Inzwischen geändert.",
      entered: "Neu",
      current: "Fremd",
    });
    render(show());
    type("Neu");
    await leave();
    expect(
      screen.getByRole("region", { name: "Aktueller Stand" }).textContent,
    ).toContain("Fremd");
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Deine Eingabe übernehmen" }),
      ),
    );
    expect(sent(1)).toMatchObject({ value: "Neu", base: "Fremd" });
  });
});

describe("a choice", () => {
  const show = (question?: Parameters<typeof SelectSetting>[0]["question"]) =>
    render(
      <SelectSetting
        {...place}
        setting="historyAccess"
        label="Verlauf"
        value="editors"
        options={[
          { id: "editors", name: "Alle" },
          { id: "managers", name: "Nur Verwalter" },
        ]}
        question={question}
      />,
    );
  const select = () => selectOf(screen.getByLabelText("Verlauf"));
  const choose = (value: string) =>
    act(async () => fireEvent.change(select(), { target: { value } }));
  const press = (name: string) =>
    act(async () => fireEvent.click(screen.getByRole("button", { name })));

  it("is saved at once", async () => {
    show();
    await choose("managers");
    expect(sent()).toMatchObject({ value: "managers", base: "editors" });
    expect(select().value).toBe("managers");
  });

  it("that takes access away asks before and names what follows", async () => {
    show({
      unless: "editors",
      title: "Verlauf einschränken",
      text: "Andere sehen ihn nicht mehr.",
      confirm: "Einschränken",
    });
    await choose("managers");
    expect(screen.getByRole("dialog").textContent).toContain(
      "Andere sehen ihn nicht mehr.",
    );
    await press("Abbrechen");
    expect(select().value).toBe("editors");
    expect(saving).not.toHaveBeenCalled();
    await choose("managers");
    await press("Einschränken");
    expect(sent()).toMatchObject({ value: "managers" });
  });
});

describe("the links", () => {
  const repo = { label: "Repo", url: "https://a.example" };
  const show = () =>
    render(<LinksSetting {...place} value={linksText([repo])} />);
  const enter = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const press = (name: string) =>
    act(async () => fireEvent.click(screen.getByRole("button", { name })));

  it("are added one by one, and only web addresses", async () => {
    show();
    enter("Name des Links", "Web");
    enter("Adresse des Links", "javascript:alert(1)");
    await press("Hinzufügen");
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(saving).not.toHaveBeenCalled();
    enter("Adresse des Links", "https://b.example");
    await press("Hinzufügen");
    expect(sent()).toMatchObject({
      setting: "webLinks",
      base: linksText([repo]),
      value: linksText([repo, { label: "Web", url: "https://b.example" }]),
    });
    expect(
      screen.getByRole("link", { name: "https://b.example" }),
    ).toBeTruthy();
  });

  it("are taken away one by one", async () => {
    show();
    await press("Link Repo entfernen");
    expect(sent()).toMatchObject({ value: "[]" });
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("a date", () => {
  it("is saved once it is left, and stays as it was for what is none", async () => {
    vi.stubGlobal("CSS", { escape: (text: string) => text });
    HTMLElement.prototype.showPopover ??= () => {};
    render(
      <>
        <TextSetting
          {...place}
          setting="startDate"
          label="Beginn"
          type="date"
          value="2027-02-24"
          to="2027-03-24"
        />
        <button>Weiter</button>
      </>,
    );
    const enter = async (text: string) => {
      const field = screen.getByRole("combobox", { name: "Beginn" });
      fireEvent.click(field);
      fireEvent.change(screen.getByLabelText("Datum eintippen"), {
        target: { value: text },
      });
      await act(async () => screen.getByText("Weiter").focus());
    };
    await enter("31.2.");
    expect(saving).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert")[1]!.textContent).toContain(
      "nicht gespeichert",
    );
    await enter("1.3.2027");
    expect(sent()).toMatchObject({ value: "2027-03-01", base: "2027-02-24" });
    expect(screen.queryByRole("alert")).toBeNull();
    vi.unstubAllGlobals();
  });
});
