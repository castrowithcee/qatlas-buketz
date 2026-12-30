import { describe, expect, it } from "vitest";
import { findNamed } from "./named";

const instance = new URL("https://qatlas-one.test");
const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PLACE = "33333333-3333-4333-8333-333333333333";
const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${n}`;
const at = (path: string, ws = WS) => `/workspaces/${ws}/${path}`;
const named = (body: string) => findNamed(body, WS, instance);

describe("what a message names", () => {
  it("is found by address, reference and short id, in the order of the text", () => {
    expect(
      named(
        [
          `Siehe https://qatlas-one.test${at(`projekte/${PLACE}/aufgaben/${id(1)}`)}, dann WEB-12.`,
          `- [Seite](${at(`wissen/${PLACE}/seiten/${id(2)}`)})`,
          `- :ref[Datei]{file="${id(3).toUpperCase()}"} und **WEB-3**`,
          `- [Lager][b] und ${"`WEB-4`"}`,
          `- <https://qatlas-one.test${at(`projekte/${PLACE}/boards/${id(5)}`)}>`,
          `- https://qatlas-one.test/api/v1/files/${id(6)}/content`,
          "",
          `[b]: ${at(`bases/${id(4)}/tabellen/${PLACE}?ansicht=1`)}`,
        ].join("\r\n"),
      ),
    ).toEqual([
      { kind: "task", id: id(1) },
      { shortId: "WEB-12" },
      { kind: "page", id: id(2) },
      { kind: "file", id: id(3) },
      { shortId: "WEB-3" },
      { kind: "base", id: id(4) },
      { kind: "board", id: id(5) },
      { kind: "file", id: id(6) },
    ]);
  });

  it("is nothing in code, elsewhere or without a card", () => {
    const task = `projekte/${PLACE}/aufgaben/${id(1)}`;
    for (const body of [
      `${"```"}\n${at(task)} WEB-12\n${"```"}`,
      `[x](${at(task, OTHER)})`,
      `[x](https://example.org${at(task)})`,
      `[x](${at(`projekte/${PLACE}`)})`,
      `[x](${at(`wissen/${PLACE}`)})`,
      `[x](${at(`chat/${PLACE}?nachricht=${id(1)}`)})`,
      `![x](${at(task)})`,
      `:ref[x]{project="${id(1)}"}`,
      `:ref[x]{task="WEB-12"}`,
      `[WEB-12](https://example.org)`,
      `https://example.org/WEB-12`,
      `:mention[WEB-12]{account="${id(1)}"}`,
    ]) {
      expect(named(body), body).toEqual([]);
    }
  });

  it("is nothing in a text beyond the limits of the parser", () => {
    expect(named(`${"> ".repeat(5_000)}x\n\nWEB-12`)).toEqual([]);
  });
});
