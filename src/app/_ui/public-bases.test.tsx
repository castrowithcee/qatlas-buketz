// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PagePublicBase } from "@/lib/shares";
import {
  endPublicBaseAction,
  loadPageBasesAction,
  previewPublicBaseAction,
  publishBaseAction,
  type ShownPreview,
} from "./public-base-actions";
import { PublicBases, PublicBaseUses } from "./public-bases";

vi.mock("./public-base-actions", () => ({
  endPublicBaseAction: vi.fn(),
  loadPageBasesAction: vi.fn(),
  previewPublicBaseAction: vi.fn(),
  publishBaseAction: vi.fn(),
}));

beforeEach(() => void vi.resetAllMocks());
afterEach(cleanup);

const item = (more: Partial<PagePublicBase> = {}): PagePublicBase => ({
  baseId: "b",
  viewId: null,
  link: { id: "s", kind: "page", title: "Hilfe", searchable: false },
  name: "Lager",
  table: "Geräte",
  stand: "private",
  grantId: null,
  canPublish: true,
  ...more,
});
const preview: ShownPreview = {
  seen: "1",
  page: "Hilfe",
  link: { id: "s", kind: "page", title: "Hilfe", searchable: true },
  base: "Lager",
  filter: "Preis unter 10 und Name ist nicht leer",
  table: "Geräte",
  view: null,
  presentation: "table",
  entries: 2,
  isRenewal: false,
  fields: [
    { name: "Name", type: "text" },
    { name: "Kontakt", type: "email" },
  ],
  group: null,
  excluded: [
    { name: "Zuständig", type: "person" },
    { name: "Rest", type: "formula", reads: "Preis" },
  ],
  used: [{ name: "Preis", type: "number", for: ["filter"] }],
  hiddenGroup: null,
  hiddenCount: 1,
};

async function show(
  items: PagePublicBase[],
  block?: { baseId: string; viewId?: string },
) {
  vi.mocked(loadPageBasesAction).mockResolvedValue(items);
  await act(async () => {
    render(<PublicBases pageId="p" block={block} />);
  });
}
const press = (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });

describe("the bases of a public page", () => {
  it("are shown only after what becomes public was told, and that again when it has changed", async () => {
    await show([item()]);
    screen.getByText("Nicht öffentlich");
    vi.mocked(previewPublicBaseAction).mockResolvedValue({
      status: "preview",
      preview,
    });
    await press(/^Öffentlich zeigen ?: Lager$/);
    expect(publishBaseAction).not.toHaveBeenCalled();
    screen.getByText("Name (Text), Kontakt (E-Mail)");
    screen.getByText("2 Einträge, höchstens 500 werden gezeigt");
    screen.getByText(/^Zuständig \(Person\) bleibt verborgen/);
    screen.getByText(/Die Formel nutzt „Preis“/);
    screen.getByText(/^Preis \(Zahl\) bleibt verborgen, bestimmt aber mit/);
    screen.getByText("Darunter sind E-Mail-Adressen.");
    const confirm = () =>
      screen.getByRole("button", { name: "Öffentlich zeigen" });
    screen.getByText("Preis unter 10 und Name ist nicht leer");
    screen.getByText("Dürfen die Seite mit diesen Einträgen aufnehmen");
    // To be read first: another press of the same key confirms nothing.
    expect(document.activeElement).toBe(
      screen.getByRole("group", {
        name: "Für alle im Internet lesbar machen?",
      }),
    );
    expect(document.activeElement?.contains(confirm())).toBe(true);

    vi.mocked(publishBaseAction).mockResolvedValueOnce({
      status: "preview",
      preview: { ...preview, seen: "2", entries: 3 },
      note: "Anders als eben.",
    });
    await press("Öffentlich zeigen");
    screen.getByText("Anders als eben.");
    screen.getByText("3 Einträge, höchstens 500 werden gezeigt");
    vi.mocked(publishBaseAction).mockResolvedValueOnce({ status: "done" });
    vi.mocked(loadPageBasesAction).mockResolvedValue([
      item({ stand: "public", grantId: "g" }),
    ]);
    await press("Öffentlich zeigen");
    expect(vi.mocked(publishBaseAction).mock.lastCall).toEqual([
      { pageId: "p", shareId: "s", baseId: "b", viewId: null },
      "2",
    ]);
    screen.getByText("Öffentlich");
    expect(screen.queryByRole("button", { name: /zeigen$/ })).toBeNull();

    vi.mocked(endPublicBaseAction).mockResolvedValue({ status: "done" });
    await press(/^Nicht mehr zeigen ?: Lager$/);
    expect(endPublicBaseAction).toHaveBeenCalledWith("g");
  });

  it("offer to who manages only one of the two nothing but the end", async () => {
    await show([
      item({ canPublish: false }),
      item({
        ...{ baseId: "c", name: null, table: null, canPublish: false },
        ...{ stand: "differs" as const, grantId: "g" },
      }),
    ]);
    screen.getByText("Eine Base, die du nicht siehst");
    screen.getByText("Öffentlich, weicht von der Ansicht ab");
    expect(
      screen.getAllByRole("button").map(({ textContent }) => textContent),
    ).toEqual(["Nicht mehr zeigen: "]);
  });

  it("are only that of the block in its own sheet", async () => {
    await show([item({ viewId: "v" }), item({ name: "Andere" })], {
      baseId: "B",
      viewId: "V",
    });
    screen.getByText("Lager · Geräte");
    expect(screen.queryByText("Andere · Geräte")).toBeNull();
  });
});

it("a base names the pages where everybody reads it", () => {
  render(
    <PublicBaseUses
      uses={[
        { grantId: "1", page: { id: "p", title: "Hilfe" }, table: "Geräte" },
        { grantId: "2", page: null, table: "Geräte" },
      ]}
    />,
  );
  screen.getByText("Geräte auf „Hilfe“");
  screen.getByText("Geräte auf einer Seite, die du nicht siehst");
});
