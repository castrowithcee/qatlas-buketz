import type { PageFiles } from "@/lib/pages";

/** What becomes of the files of pages that change their place. */
export const filesAnswer = ({ moving, left, leftHidden }: PageFiles) => ({
  taken: moving.length,
  left,
  leftHidden,
});
