import { createHash } from "node:crypto";
import type { PageFilesPreview } from "@/lib/pages";

/** What a preview shows about the files of the pages, without those that others may not see. */
export type ShownFiles = {
  moving: number;
  left: { id: string; name: string }[];
  leftHidden: number;
  copyable: number;
  isTooMuchToCopy: boolean;
};

export const shownFiles = ({
  moving,
  left,
  leftHidden,
  copyable,
  isTooMuchToCopy,
}: PageFilesPreview): ShownFiles => ({
  moving: moving.length,
  left,
  leftHidden,
  copyable,
  isTooMuchToCopy,
});

/** Stands for what was shown, short even with many files. */
export const seenFiles = (files: ShownFiles) =>
  createHash("sha256").update(JSON.stringify(files)).digest("base64url");
