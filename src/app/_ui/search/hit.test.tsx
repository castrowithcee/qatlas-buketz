// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { dayText, hitPath, HitRow, type ShownHit } from "./hit";
import { Marked } from "./marked";

afterEach(cleanup);

const hit = (more: Partial<ShownHit> = {}): ShownHit => ({
  kind: "task",
  id: "id",
  shortId: null,
  title: "Weinliste",
  titleMatches: [],
  symbol: null,
  parent: null,
  path: null,
  workspace: { id: "w", name: "Werk" },
  place: { id: "p", kind: "project", name: "Relaunch", archived: false },
  excerpt: null,
  section: null,
  contentState: null,
  updatedOn: "2026-12-20",
  person: null,
  deletion: null,
  message: null,
  ...more,
});
const show = (shown: ShownHit) =>
  render(
    <ul>
      <HitRow
        hit={shown}
        today="2026-12-23"
        withWorkspace={false}
        selected={false}
        onSelect={() => {}}
      />
    </ul>,
  ).container;

describe("Marked", () => {
  const marks = (box: HTMLElement) =>
    [...box.querySelectorAll("mark")].map(({ textContent }) => textContent);

  it("marks every match and keeps the text", () => {
    const text = "Wein, Weinkarte und Wein";
    const { container } = render(
      <Marked
        text={text}
        matches={[
          [0, 4],
          [6, 10],
          [20, 24],
        ]}
      />,
    );
    expect(container.textContent).toBe(text);
    expect(marks(container)).toEqual(["Wein", "Wein", "Wein"]);
  });

  it("shows HTML as text, inside of a match and around it", () => {
    const text = "<img src=x onerror=alert(1)> <script>wein</script>";
    const { container } = render(
      <Marked
        text={text}
        matches={[
          [0, 28],
          [37, 41],
        ]}
      />,
    );
    expect(container.textContent).toBe(text);
    expect(marks(container)).toEqual(["<img src=x onerror=alert(1)>", "wein"]);
    expect(container.querySelector("img, script")).toBeNull();
  });
});

describe("HitRow", () => {
  it("names no place for a page that is only shared", () => {
    const page = hit({
      kind: "page",
      place: null,
      section: { id: "kopf", text: "Preise" },
    });
    expect(hitPath(page)).toBe("/workspaces/w/geteilt/id#kopf");
    expect(show(page).textContent).toContain("Mit mir geteilt");
  });

  it("shows title, excerpt and names of others as text", () => {
    const evil = "<b onclick=x>y</b>";
    const box = show(
      hit({
        title: evil,
        titleMatches: [[0, 2]],
        excerpt: { text: evil, matches: [[3, 10]] },
        place: { id: "p", kind: "project", name: evil, archived: false },
      }),
    );
    expect(box.querySelector("b")).toBeNull();
    expect(box.textContent!.split(evil)).toHaveLength(4);
  });

  it("names the task of a comment and that its author comes from an import", () => {
    show(
      hit({
        kind: "comment",
        parent: { kind: "task", id: "t" },
        person: {
          type: "import",
          name: "Gast",
          importedBy: { type: "account", tokenName: null, account: null },
        },
      }),
    );
    expect(
      screen.getByRole("link", { name: "Kommentar: Kommentar zu „Weinliste“" }),
    ).toBeTruthy();
    expect(screen.getByText("Gast (importiert)")).toBeTruthy();
  });

  it("names base, table and field of an entry, also of one without a name", () => {
    const box = show(
      hit({
        kind: "base_entry",
        title: "",
        place: { id: "b", kind: "base", name: "Lager", archived: false },
        parent: { kind: "base_table", id: "t" },
        path: [{ id: "t", title: "Artikel" }],
        section: { id: "f", text: "Notiz" },
      }),
    );
    expect(
      screen.getByRole("link", { name: "Eintrag: Ohne Namen" }),
    ).toBeTruthy();
    expect(box.textContent).toContain("Lager / Artikel");
    expect(screen.getByText("Notiz")).toBeTruthy();
  });

  it("tells how long something deleted stays and who deleted it", () => {
    const anna = {
      type: "account" as const,
      tokenName: null,
      account: { id: "a", name: "Anna" },
    };
    const deletion: NonNullable<ShownHit["deletion"]> = {
      deletedAt: "2026-12-22T10:00:00.000Z",
      deletedOn: "2026-12-22",
      deletedBy: anna,
      restorableUntil: "2026-12-28T10:00:00.000Z",
      daysLeft: 5,
      below: 2,
      deletedWith: null,
      places: [],
      hiddenPlaces: 0,
      version: 1,
    };
    const shown = { kind: "page" as const, updatedOn: "2026-12-22" };
    show(hit({ ...shown, person: anna, deletion }));
    expect(screen.queryByRole("link")).toBeNull();
    for (const text of [
      "Noch 5 Tage",
      "Gelöscht von Anna, Gestern",
      "mit 2 Unterseiten",
    ]) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    cleanup();
    // Without the right to the history, and with a trash that never ends.
    show(hit({ ...shown, deletion: { ...deletion, daysLeft: null } }));
    expect(screen.getByText("Gelöscht, Gestern")).toBeTruthy();
    expect(screen.getByText("Ohne Frist")).toBeTruthy();
  });
});

describe("a message", () => {
  const anna = {
    type: "account" as const,
    tokenName: null,
    account: { id: "a", name: "Anna" },
  };
  const message = (
    kind: "open" | "private" | "place" | "direct",
    {
      name = "Kelter",
      threadId = null as string | null,
      archived = false,
    } = {},
  ) =>
    hit({
      kind: "message",
      title: name,
      place: null,
      person: anna,
      excerpt: { text: "Die Presse ist bestellt", matches: [[4, 10]] },
      // One hour before midnight in UTC, the next day here.
      message: {
        channel: { id: "c", name, kind, archived },
        threadId,
        sentAt: "2026-12-21T23:30:00.000Z",
      },
    });

  it("tells who wrote it, where and when, and leads to its place", () => {
    const shown = message("private");
    const box = show(shown);
    const link = screen.getByRole("link", {
      name: "Nachricht: Anna in Kelter",
    });
    expect(link.getAttribute("href")).toBe("/workspaces/w/chat/c?nachricht=id");
    expect(box.textContent).toContain("Gestern, 00:30");
    expect(box.textContent).toContain("Privater Channel");
    expect(box.querySelector("mark")!.textContent).toBe("Presse");
  });

  it("leads into the thread of a reply", () => {
    const reply = message("open", { threadId: "t", archived: true });
    expect(hitPath(reply)).toBe("/workspaces/w/chat/c?thread=t&nachricht=id");
    const box = show(reply);
    expect(box.textContent).toContain("Channel / Thread");
    expect(screen.getByText("Archiviert")).toBeTruthy();
  });

  it("names the other person of a direct conversation", () => {
    show(message("direct", { name: "Bert" }));
    show(message("direct", { name: "Anna" }));
    expect(
      screen.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual(["Nachricht: Anna an Bert", "Nachricht: Anna"]);
    expect(screen.getAllByText("Direktnachricht")).toHaveLength(2);
  });
});

describe("hitPath", () => {
  const teamspace = {
    id: "t",
    kind: "teamspace" as const,
    name: "Handbuch",
    archived: false,
  };
  it.each<[string, Partial<ShownHit>, string]>([
    ["task", {}, "/workspaces/w/projekte/p/aufgaben/id"],
    [
      "comment",
      { kind: "comment", parent: { kind: "task", id: "t" } },
      "/workspaces/w/projekte/p/aufgaben/t?kommentar=id",
    ],
    [
      "section of a page",
      { kind: "page", section: { id: "h1", text: "Preise" } },
      "/workspaces/w/projekte/p/dokumentation/id#h1",
    ],
    [
      "page of a teamspace",
      { kind: "page", place: teamspace },
      "/workspaces/w/wissen/t/seiten/id",
    ],
    ["file", { kind: "file" }, "/workspaces/w/projekte/p/dateien/id"],
    [
      "file of a base",
      {
        kind: "file",
        place: { id: "b", kind: "base", name: "Lager", archived: false },
      },
      "/workspaces/w/bases/b/dateien/id",
    ],
    ["project", { kind: "project" }, "/workspaces/w/projekte/id"],
    ["teamspace", { kind: "teamspace" }, "/workspaces/w/wissen/id"],
    ["base", { kind: "base" }, "/workspaces/w/bases/id"],
    [
      "entry of a base",
      {
        kind: "base_entry",
        place: { id: "b", kind: "base", name: "Lager", archived: false },
        parent: { kind: "base_table", id: "t" },
        section: { id: "f", text: "Notiz" },
      },
      "/workspaces/w/bases/b/tabellen/t?eintrag=id",
    ],
    [
      "app of a base",
      {
        kind: "base_app",
        place: { id: "b", kind: "base", name: "Lager", archived: false },
      },
      "/workspaces/w/bases/b/apps/id",
    ],
  ])("leads to a %s", (_, more, path) => {
    expect(hitPath(hit(more))).toBe(path);
  });
});

it("names days near today", () => {
  expect(
    ["2026-01-01", "2025-12-31", "2025-12-30"].map((day) =>
      dayText(day, "2026-01-01"),
    ),
  ).toEqual(["Heute", "Gestern", "30.12.2025"]);
  expect(dayText("2026-12-17", "2026-12-23")).toBe("17. Dez.");
});
