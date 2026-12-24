import type { FileEntry } from "@/lib/files/entries";
import type { ContentPlaceKind } from "@/lib/permissions";

export type FilePlace = {
  kind: ContentPlaceKind;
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
  | "placeName"
  | "folderId"
  | "scanStatus"
>;

type PlaceKeys = "projectId" | "teamspaceId" | "personalId" | "placeName";

/** What the rules for a drop have to know of an entry. */
export type Listed = Pick<Subject, "kind" | "id" | "name" | PlaceKeys>;

export function placeOf({
  projectId,
  teamspaceId,
  personalId,
  placeName: name,
}: Pick<Subject, PlaceKeys>): FilePlace {
  if (projectId !== null) return { kind: "project", id: projectId, name };
  return teamspaceId !== null
    ? { kind: "teamspace", id: teamspaceId, name }
    : { kind: "personal", id: personalId!, name };
}

/** In the order in which places are offered. */
export const PLACE_GROUPS = [
  ["project", "Projekte"],
  ["teamspace", "Teamspaces"],
  ["personal", "Persönliche Bereiche"],
] as const;

/** Names a place whose files are shown, once for each in the address. */
export const PLACE_PARAM = "ort";
