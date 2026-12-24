import type { Drop } from "../drag";
import {
  placeOf,
  type FilePlace,
  type Listed,
  type Spot,
  type Subject,
} from "./subject";

/** What may be dropped where: files and folders of a list, and files from the device. */

/** What the view knows of its surroundings. */
export type Surroundings = {
  /** Of the list. */
  entries: Listed[];
  home: Spot | null;
  /** The places that take files from the account. */
  places: FilePlace[];
};

type Target = Pick<Drop, "list" | "into" | "zone">;

/** Where the drop puts it. Null for what takes no files, such as a base, a page or a file. */
export function spotOf(
  { list, into, zone }: Target,
  { entries, home, places }: Surroundings,
): Spot | null {
  const placeWith = (id: string | undefined) =>
    places.find((place) => place.id === id);
  if (zone?.kind === "folder") {
    // A step of the path. Its first one is the top of the place, which has no id.
    const place = placeWith(home?.place.id);
    return place
      ? zone.id
        ? { place, folderId: zone.id, folderName: zone.name }
        : { place, folderId: null }
      : null;
  }
  if (zone) {
    // Not one of the pages that lie under a teamspace.
    const place = into && list === zone.id && placeWith(zone.id);
    return place ? { place, folderId: null } : null;
  }
  const folder = entries.find(
    ({ kind, id }) => kind === "folder" && id === list,
  );
  const place = folder && placeWith(placeOf(folder).id);
  return place ? { place, folderId: folder.id, folderName: folder.name } : null;
}

/** What the drop of a file or folder does. Null where it cannot go or lies already. */
export function describeMove(subject: Subject, spot: Spot | null) {
  if (!spot || spot.folderId === subject.id) return null;
  const { place, folderId, folderName } = spot;
  const isElsewhere = place.id !== placeOf(subject).id;
  if (!isElsewhere && folderId === subject.folderId) return null;
  if (folderName === undefined) return `Nach „${place.name}“ verschieben`;
  return isElsewhere
    ? `In „${folderName}“ in „${place.name}“ ablegen`
    : `In „${folderName}“ ablegen`;
}

export const describeUpload = ({ place, folderName }: Spot) =>
  `Hochladen in „${folderName ?? place.name}“`;
