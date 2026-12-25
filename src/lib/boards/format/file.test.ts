import { setFlagsFromString } from "node:v8";
import { describe, expect, it, vi } from "vitest";
import { readExcalidraw, withFiles, writeExcalidraw } from "./file";
import { arrow, bindingTo, shape, text } from "./test-board";
import { viewOf } from "./view";

const FILE = "0f0e0d0c-0b0a-4908-8706-050403020100";

const file = (elements: unknown[], more: object = {}) =>
  JSON.stringify({ type: "excalidraw", version: 2, elements, ...more });

describe("excalidraw file", () => {
  it("round trips without loss, unknown fields included", () => {
    const stored = [
      shape("box", "a0", { future: { a: [1] } }),
      text("label", "a1", { containerId: "box" }),
      arrow("line", "a2", { startBinding: bindingTo("box") }),
      shape("odd", "a3", { type: "hologram", rays: 3 }),
      shape("pic", "a4", {
        type: "image",
        customData: { file: FILE, note: 1 },
      }),
    ];
    const { json, fileIds } = writeExcalidraw(viewOf(stored));
    expect(fileIds).toEqual([FILE]);
    const written = JSON.parse(json);
    expect(written.files).toEqual({});
    expect(written.elements[0]).toMatchObject({
      version: 1,
      isDeleted: false,
      boundElements: [
        { type: "text", id: "label" },
        { type: "arrow", id: "line" },
      ],
    });
    expect(written.elements[4].fileId).toBe(FILE);

    const read = readExcalidraw(json);
    if (!read.ok) throw new Error(read.problem);
    expect(read.fileIds).toEqual([FILE]);
    read.elements.forEach((element, n) => {
      expect(element).toMatchObject(stored[n]!);
    });
    expect(writeExcalidraw(viewOf(read.elements)).json).toBe(json);
  });

  it("names no file but the one the element shows", () => {
    const fileId = FILE.replace("0f", "1f");
    const { json, fileIds } = writeExcalidraw([
      shape("other", "a0", {
        type: "image",
        customData: { file: FILE },
        fileId,
      }),
      shape("none", "a1", { type: "image", fileId }),
      shape("box", "a2", { fileId }),
    ]);
    expect(json).not.toContain(fileId);
    expect(fileIds).toEqual([FILE]);
    expect(readExcalidraw(json)).toMatchObject({ fileIds: [FILE] });
  });

  it("says of a file that must not be named only that it is hidden", () => {
    const other = FILE.replace("0f", "1f");
    const image = { type: "image", customData: { file: FILE, note: 1 } };
    const { json, fileIds } = writeExcalidraw(
      viewOf([
        shape("pic", "a0", image),
        shape("seen", "a1", { ...image, customData: { file: other } }),
        shape("box", "a2", { customData: { file: FILE } }),
      ]),
      undefined,
      (fileId) => fileId === other,
    );
    expect(json).not.toContain(FILE);
    expect(fileIds).toEqual([other]);
    expect(JSON.parse(json).elements).toMatchObject([
      { customData: { note: 1 }, fileId: "hidden" },
      { customData: { file: other }, fileId: other },
      { customData: {} },
    ]);
    // Such a file still is one that can be read in.
    expect(readExcalidraw(json)).toMatchObject({
      ok: true,
      fileIds: [other],
      withoutFile: ["pic"],
    });
  });

  it("gives embedded images back as bytes, to be named by their file", () => {
    const read = readExcalidraw(
      file([{ ...shape("pic", "a0"), type: "image", fileId: "abc" }], {
        files: { abc: { dataURL: "data:image/png;base64,iVBORw==" } },
      }),
    );
    if (!read.ok) throw new Error(read.problem);
    expect(read.images).toMatchObject([
      { fileId: "abc", mimeType: "image/png", elementIds: ["pic"] },
    ]);
    expect([...read.images[0]!.bytes]).toEqual([137, 80, 78, 71]);
    const [element] = withFiles(
      read.elements,
      read.images,
      new Map([["abc", FILE]]),
    );
    expect(element!.customData).toEqual({ file: FILE });
    expect(element).not.toHaveProperty("fileId");
  });

  it("reads a large image also in a process that has compiled many patterns", async () => {
    // V8 does the same by itself after about a megabyte of compiled patterns.
    setFlagsFromString("--no-regexp-optimization");
    try {
      vi.resetModules();
      const { readExcalidraw } = await import("./file");
      const bytes = Buffer.alloc(9_000_000, "anders");
      const read = readExcalidraw(
        file([{ ...shape("pic", "a0"), type: "image", fileId: "abc" }], {
          files: {
            abc: {
              dataURL: `data:image/png;base64,${bytes.toString("base64")}`,
            },
          },
        }),
      );
      if (!read.ok) throw new Error(read.problem);
      expect(bytes.equals(read.images[0]!.bytes)).toBe(true);
    } finally {
      setFlagsFromString("--regexp-optimization");
    }
  });

  it.each([
    "data:image/png;base64,",
    "data:image/png;base64,==",
    "data:image/png;base64,AA=A",
    "data:image/png;base64,AAAA===",
    "data:image/png;base64,AA AA",
    "data:text/html;base64,AAAA",
    `data:image/${"a".repeat(200)};base64,AAAA`,
  ])("takes nothing else for an embedded image: %s", (dataURL) => {
    expect(
      readExcalidraw(
        file([{ ...shape("pic", "a0"), type: "image", fileId: "abc" }], {
          files: { abc: { dataURL } },
        }),
      ),
    ).toMatchObject({ ok: false, problem: "invalid_file" });
  });

  it("leaves deleted elements out", () => {
    const read = readExcalidraw(
      file([{ ...shape("a", "a0"), isDeleted: true }]),
    );
    expect(read).toMatchObject({ ok: true, elements: [] });
  });

  it.each([
    ["invalid_json", "{"],
    ["not_excalidraw", JSON.stringify({ type: "other" })],
    [
      "not_excalidraw",
      "<html><script>alert(1)</script></html>".replace(/.*/, '"<html>"'),
    ],
    ["unknown_version", JSON.stringify({ type: "excalidraw", version: 3 })],
    ["invalid_structure", JSON.stringify({ type: "excalidraw", version: 2 })],
    ["invalid_structure", file([1])],
    ["duplicate_id", file([shape("a", "a0"), shape("a", "a1")])],
    ["invalid_element", file([{ type: "x" }])],
    [
      "too_many_elements",
      file(Array.from({ length: 10_001 }, (_, n) => shape(`s${n}`, "a0"))),
    ],
    [
      "invalid_file",
      file([{ ...shape("a", "a0"), type: "image", fileId: "f" }], {
        files: { f: { dataURL: "https://example.com/a.png" } },
      }),
    ],
  ])("refuses with %s", (problem, json) => {
    expect(readExcalidraw(json)).toMatchObject({ ok: false, problem });
  });

  it("removes a script link", () => {
    const read = readExcalidraw(
      file([{ ...shape("a", "a0"), link: "javascript:alert(1)" }]),
    );
    expect(read).toMatchObject({ elements: [{ link: null }] });
  });
});
