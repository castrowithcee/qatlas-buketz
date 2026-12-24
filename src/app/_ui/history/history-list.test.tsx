// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShownActor } from "../actor";
import { HistoryList } from "./history-list";
import type { HistoryEntry, HistoryItem, HistoryPart } from "./items";

afterEach(cleanup);

const agent: ShownActor = {
  type: "agent",
  tokenName: "Nachtlauf",
  account: { id: "a", name: "Ada" },
};
const entry = (
  id: string,
  at: string | null,
  rest: Partial<HistoryEntry> = {},
): HistoryEntry => ({
  id,
  kind: "details",
  at,
  actors: [agent],
  text: `hat ${id} geändert`,
  ...rest,
});
const show = (
  items: HistoryItem[],
  {
    next = null,
    load = vi.fn(),
    canCompare = true,
  }: {
    next?: string | null;
    load?: (after: string) => Promise<HistoryPart | null>;
    canCompare?: boolean;
  } = {},
) =>
  render(
    <HistoryList
      first={{ items, next }}
      load={load}
      now="2026-12-24T11:00:00.000Z"
      dayHeading="h3"
      path="/a/verlauf"
      filter="content"
      compared={[2]}
      canCompare={canCompare}
    />,
  );

describe("HistoryList", () => {
  it("bundles by day and shows each change when unfolded", () => {
    show([
      entry("Status", "2026-12-24T05:12:00.000Z"),
      entry("Beginn", "2026-12-24T05:02:00.000Z"),
      entry("Typ", "2026-12-23T10:00:00.000Z"),
      entry("Titel", "2026-12-01T10:00:00.000Z"),
      entry("Alt", "2025-12-01T10:00:00.000Z"),
      entry("Uralt", null, { actors: [] }),
    ]);
    expect(
      screen.getAllByRole("heading", { level: 3 }).map((it) => it.textContent),
    ).toEqual([
      "Heute",
      "Gestern",
      "1. Dezember",
      "1. Dezember 2025",
      "Früher",
    ]);
    const today = within(screen.getByRole("region", { name: "Heute" }));
    expect(today.getByText("Agent ‚Nachtlauf‘ für Ada")).toBeDefined();
    expect(today.getByText(/hat 2 Angaben geändert/)).toBeDefined();
    expect(today.getByText("06:02 bis 06:12")).toBeDefined();
    expect(today.getByText("Einzeln zeigen")).toBeDefined();
    expect(today.getByText(/hat Beginn geändert/)).toBeDefined();
    const old = within(screen.getByRole("region", { name: "Früher" }));
    expect(old.getByText("Unbekannt")).toBeDefined();
    expect(old.getByText("Zeitpunkt unbekannt")).toBeDefined();
  });

  it("goes on with a bundle that began on the part before", async () => {
    const load = vi.fn().mockResolvedValue({
      items: [entry("Beginn", "2026-12-24T05:02:00.000Z")],
      next: null,
    });
    show([entry("Status", "2026-12-24T05:12:00.000Z")], {
      next: "weiter",
      load,
    });
    expect(screen.queryByText("Einzeln zeigen")).toBeNull();
    await act(async () =>
      screen.getByRole("button", { name: "Ältere Einträge laden" }).click(),
    );
    expect(load).toHaveBeenCalledWith("weiter");
    expect(screen.getByText(/hat 2 Angaben geändert/)).toBeDefined();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("leads to the comparison and marks what is compared", () => {
    const content = { kind: "content" as const, text: "hat bearbeitet" };
    show([
      entry("neu", "2026-12-24T05:12:00.000Z", { ...content, version: 3 }),
      entry("alt", "2026-12-23T05:12:00.000Z", { ...content, version: 2 }),
      entry("ohne", "2026-12-22T05:12:00.000Z", content),
    ]);
    expect(
      screen
        .getAllByRole("link", { name: /^Vergleichen/ })
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/a/verlauf?filter=inhalt&von=3",
      "/a/verlauf?filter=inhalt&von=2",
    ]);
    const marked = screen
      .getAllByRole("listitem")
      .map((it) => it.className.includes("bg-raise"));
    expect(marked).toEqual([false, true, false]);
  });

  it("names everybody who took part and offers to read a single version", () => {
    show(
      [
        entry("beide", "2026-12-24T05:12:00.000Z", {
          kind: "content",
          version: 1,
          actors: [
            agent,
            {
              type: "account",
              tokenName: null,
              account: { id: "b", name: "Bo" },
            },
          ],
        }),
      ],
      { canCompare: false },
    );
    expect(screen.getByText("Agent ‚Nachtlauf‘ für Ada, Bo")).toBeDefined();
    expect(screen.getByText(/haben beide geändert/)).toBeDefined();
    expect(screen.getByRole("link", { name: /^Ansehen/ })).toBeDefined();
  });

  it("tells of hidden entries only how many there are", () => {
    show([
      { id: "1", isHidden: true },
      { id: "2", isHidden: true },
    ]);
    expect(screen.getByText(/^2 Einträge sind verborgen/)).toBeDefined();
    expect(screen.queryByRole("listitem")).toBeNull();
  });
});
