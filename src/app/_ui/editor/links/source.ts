import type { PreviewScope } from "@/lib/link-previews";
import { loadLinkPreviewsAction, requestLinkPreviewAction } from "../actions";
import type { PreviewSource } from "./previews";

/** The previews for what is written in the page, task or new task of the project. */
export const previewsFrom = (
  kind: PreviewScope["kind"],
  id: string,
): PreviewSource => ({
  load: (addresses) => loadLinkPreviewsAction({ kind, id }, addresses),
  request: (address, reload) =>
    requestLinkPreviewAction({ kind, id }, address, reload),
});
