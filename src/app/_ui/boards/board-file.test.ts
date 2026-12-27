import { describe, expect, it, vi } from "vitest";
import { fileNameOf } from "../download";
import { boardNameOf, readFile, refusalOf } from "./board-file";

vi.mock("../board/load-surface", () => ({}));

const file = (data: unknown) =>
  new Blob([typeof data === "string" ? data : JSON.stringify(data)]);
const drawing = (elements: unknown[]) => ({
  type: "excalidraw",
  version: 2,
  elements,
});

describe("board files", () => {
  it("names a download after the board and a board after its file", () => {
    expect(fileNameOf('Weg: a/b "c"?', "png")).toBe("Weg- a-b -c-.png");
    expect(fileNameOf("..", "svg")).toBe("Board.svg");
    expect(boardNameOf("Shopweg.excalidraw")).toBe("Shopweg");
    expect(boardNameOf(".excalidraw")).toBe("Neues Board");
  });

  it("takes a drawing and tells why it takes no other file", async () => {
    expect((await readFile(file(drawing([{}])))).ok).toBe(true);
    expect(await readFile(file("{"))).toEqual({
      ok: false,
      message: "Das ist keine gültige .excalidraw-Datei.",
    });
    expect((await readFile(file({ type: "other" }))).ok).toBe(false);
    const many = await readFile(file(drawing(Array(10_001).fill({}))));
    expect(many).toMatchObject({ ok: false });
    const large = { size: 32_000_001 } as Blob;
    expect(await readFile(large)).toMatchObject({ ok: false });
  });

  it("says in words what the API refused", () => {
    expect(refusalOf(413, "too_large")).toContain("32 MB");
    expect(refusalOf(413, "too_large", "files")).toContain("Bild");
    expect(refusalOf(413, "board_too_large")).toContain("10.000");
    expect(refusalOf(507, "storage_limit_reached")).toContain("Speichergrenze");
    expect(refusalOf(422, "unsupported_image")).toContain("abgewiesen");
    expect(refusalOf(409, "element_conflict")).toContain("inzwischen");
    expect(refusalOf(422, "invalid_content")).toContain("gültige");
  });
});
