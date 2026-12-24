import type { PageFiles, PageFilesPreview } from "@/lib/pages";

/** What became of the files of pages that changed their place. */
export const filesAnswer = (files: PageFiles) => ({
  ...counted(files),
  copied: files.copied.length,
});

/** What would become of them. */
export const filesPreviewAnswer = (files: PageFilesPreview) => ({
  ...counted(files),
  copyable: files.copyable,
  isTooMuchToCopy: files.isTooMuchToCopy,
});

const counted = ({ moving, left, leftHidden }: PageFiles) => ({
  taken: moving.length,
  left,
  leftHidden,
});
