import { describe, expect, it } from "vitest";
import { FILE_MOVE_MAX_ITEMS } from "@/lib/files/rules";
import {
  fileEntryCursorSchema,
  fileEntryListQuerySchema,
  fileMoveSchema,
} from "./dateiablage";
import {
  fileRestorationSchema,
  fileTrashCursorSchema,
} from "./dateipapierkorb";

const ID = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const ids = (length: number) => Array.from({ length }, () => ID);

describe("the request to move files", () => {
  const isValid = (body: object) => fileMoveSchema.safeParse(body).success;

  it("goes to the top of the place unless it names a folder", () => {
    expect(fileMoveSchema.parse({ files: [ID], projectId: ID })).toEqual({
      files: [ID],
      folders: [],
      projectId: ID,
      folderId: null,
    });
  });

  it("names exactly one place, also where they come from", () => {
    const body = { files: [ID], projectId: ID };
    expect(isValid({ ...body, from: { teamspaceId: ID } })).toBe(true);
    expect(isValid({ files: [ID], personalId: ID })).toBe(true);
    expect(isValid({ files: [ID], baseId: ID, from: { baseId: ID } })).toBe(
      true,
    );
    expect(isValid({ ...body, personalId: ID })).toBe(false);
    expect(isValid({ ...body, baseId: ID })).toBe(false);
    expect(isValid({ files: [ID] })).toBe(false);
    expect(isValid({ ...body, teamspaceId: ID })).toBe(false);
    expect(isValid({ ...body, from: {} })).toBe(false);
  });

  it("is limited over files and folders together", () => {
    const some = (files: number, folders: number) =>
      isValid({ files: ids(files), folders: ids(folders), projectId: ID });
    expect(some(0, 0)).toBe(false);
    expect(some(FILE_MOVE_MAX_ITEMS - 1, 1)).toBe(true);
    expect(some(FILE_MOVE_MAX_ITEMS, 1)).toBe(false);
  });
});

it("filters the list by several places", () => {
  const parse = (place: string) =>
    fileEntryListQuerySchema.safeParse({ place }).data?.place;
  expect(parse(`${ID},${ID}`)).toEqual([ID, ID]);
  expect(parse("x")).toBeUndefined();
});

it("takes no cursor that the database cannot read", () => {
  const entry = (name: string) =>
    fileEntryCursorSchema.safeParse({ kind: "file", name, id: ID }).success;
  expect(entry("plan")).toBe(true);
  expect(entry("pl\0an")).toBe(false);
  const trashed = (key: string) =>
    fileTrashCursorSchema.safeParse({ key, id: ID }).success;
  expect(trashed("1766534400000000")).toBe(true);
  for (const key of ["1\0", "1".repeat(19), "", "-1"]) {
    expect(trashed(key), key).toBe(false);
  }
});

it("restores files where they were or in one other place", () => {
  const isValid = (body: object) =>
    fileRestorationSchema.safeParse(body).success;
  expect(isValid({ files: [ID] })).toBe(true);
  expect(isValid({ files: [ID], teamspaceId: ID })).toBe(true);
  expect(isValid({ files: [ID], personalId: ID })).toBe(true);
  expect(isValid({ files: [ID], baseId: ID })).toBe(true);
  expect(isValid({ files: [ID], personalId: ID, projectId: ID })).toBe(false);
  expect(isValid({ files: [ID], baseId: ID, projectId: ID })).toBe(false);
  expect(isValid({ files: [ID], projectId: ID, teamspaceId: ID })).toBe(false);
  expect(isValid({ files: [] })).toBe(false);
  expect(isValid({ files: ids(FILE_MOVE_MAX_ITEMS + 1) })).toBe(false);
});
