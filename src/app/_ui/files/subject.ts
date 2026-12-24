import type { FileEntry } from "@/lib/files/entries";

export type FilePlace = {
  kind: "project" | "teamspace";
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
  | "placeName"
  | "folderId"
  | "scanStatus"
>;

/** What the rules for a drop have to know of an entry. */
export type Listed = Pick<
  Subject,
  "kind" | "id" | "name" | "projectId" | "teamspaceId" | "placeName"
>;

export const placeOf = ({
  projectId,
  teamspaceId,
  placeName: name,
}: Pick<Subject, "projectId" | "teamspaceId" | "placeName">): FilePlace =>
  projectId === null
    ? { kind: "teamspace", id: teamspaceId!, name }
    : { kind: "project", id: projectId, name };

export const PLACE_KINDS = { project: "Projekt", teamspace: "Teamspace" };
export const PLACE_GROUPS = { project: "Projekte", teamspace: "Teamspaces" };

/** Names a place whose files are shown, once for each in the address. */
export const PLACE_PARAM = "ort";
