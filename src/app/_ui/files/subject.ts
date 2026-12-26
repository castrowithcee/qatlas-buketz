import type { FileEntry } from "@/lib/files/entries";
import type { PlaceKind } from "@/lib/permissions";

export type FilePlace = {
  kind: PlaceKind;
  id: string;
  name: string;
};

/** Where files lie or go: a folder of a place, or its top. */
export type Spot = {
  place: FilePlace;
  folderId: string | null;
  /** Of the folder, where it is said. */
  folderName?: string;
};

/** A file or folder as it was shown when its menu was used. */
export type Subject = Pick<
  FileEntry,
  | "kind"
  | "id"
  | "name"
  | "version"
  | "projectId"
  | "teamspaceId"
  | "personalId"
  | "baseId"
  | "placeName"
  | "folderId"
  | "scanStatus"
>;

type PlaceKeys =
  "projectId" | "teamspaceId" | "personalId" | "baseId" | "placeName";

/** What the rules for a drop have to know of an entry. */
export type Listed = Pick<Subject, "kind" | "id" | "name" | PlaceKeys>;

export function placeOf({
  projectId,
  teamspaceId,
  personalId,
  baseId,
  placeName: name,
}: Pick<Subject, PlaceKeys>): FilePlace {
  if (projectId !== null) return { kind: "project", id: projectId, name };
  if (teamspaceId !== null) return { kind: "teamspace", id: teamspaceId, name };
  return personalId !== null
    ? { kind: "personal", id: personalId, name }
    : { kind: "base", id: baseId!, name };
}

/** In the order in which places are offered. */
export const PLACE_GROUPS = [
  ["project", "Projekte"],
  ["teamspace", "Teamspaces"],
  ["base", "Bases"],
  ["personal", "Persönliche Bereiche"],
] as const;

/** Names a place whose files are shown, once for each in the address. */
export const PLACE_PARAM = "ort";
