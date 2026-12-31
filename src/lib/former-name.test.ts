import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { currentFormat, currentSource, withCurrentName } from "./former-name";
import { isOwnCsvMarker, OWN_CSV_MARKER } from "./import/own-csv";
import { findAgentMentions, findMentions } from "./notifications/mentions";

const id = randomUUID();

describe("what carries the former name", () => {
  it("is read as if it was written today", () => {
    expect(currentFormat("buketz-base")).toBe("qatlas-one-base");
    expect(currentFormat("buketz-page")).toBe("qatlas-one-page");
    expect(currentFormat("buketz-workspace")).toBe("qatlas-one-workspace");
    expect(currentSource(`buketz:${id}`)).toBe(`qatlas-one:${id}`);
    expect(
      withCurrentName({ format: "buketz-base", source: `buketz:${id}`, a: 1 }),
    ).toEqual({ format: "qatlas-one-base", source: `qatlas-one:${id}`, a: 1 });
    expect(isOwnCsvMarker("ID (Buketz CSV 1)")).toBe(true);
    expect(isOwnCsvMarker(OWN_CSV_MARKER)).toBe(true);
    expect(findMentions(`[@A](buketz:account/${id})`)).toEqual([id]);
    expect(findAgentMentions(`[@A](buketz:agent/${id})`)).toEqual([id]);
  });

  it("is told apart from what only looks like it", () => {
    for (const other of ["buketz-other", "x-buketz-base", "markdown", null]) {
      expect(currentFormat(other)).toBe(other);
    }
    for (const other of ["buketz:inventory", `x:buketz:${id}`, 7]) {
      expect(currentSource(other)).toBe(other);
    }
    expect(withCurrentName({ source: { kind: "page" } })).toEqual({
      source: { kind: "page" },
    });
    expect(isOwnCsvMarker("ID (Buketz CSV 2)")).toBe(false);
  });
});
