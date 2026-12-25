import type { DispensableList } from "@/lib/files/rules";

// Apart from the address, which the client does not need to read.
export const CLEANUP_LISTS: {
  id: DispensableList;
  /** In the address, none for the first one. */
  param: string | null;
  title: string;
}[] = [
  { id: "unused", param: null, title: "Nirgends verwendet" },
  { id: "archived", param: "archiviert", title: "Nur an Archiviertem" },
  {
    id: "not_opened",
    param: "nicht-geoeffnet",
    title: "Lange nicht geöffnet",
  },
  { id: "old_versions", param: "alte-versionen", title: "Alte Versionen" },
];
