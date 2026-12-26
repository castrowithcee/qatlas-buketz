import { errors } from "@/lib/api/errors";
import type { AppReader } from "@/lib/apps";
import {
  appEntryContent,
  appEntryList,
  appFileContent,
  appViewChart,
  appViewSummary,
} from "./entries";

/** As the API names what it reads of an app. */
const PARTS =
  /^pages\/([^/]+)(?:\/blocks\/([^/]+))?\/(?:(entries|entries\/summary|chart)|entries\/([^/]+)(?:\/files\/([^/]+)\/content)?)$/;

/** What the API reads at this path below an app, for a reader whom it does not know. */
export function readAppPart(
  request: Request,
  reader: AppReader,
  appId: string,
  path: string,
  personId?: string,
): Promise<Response> {
  const [, pageId, blockId, what, entryId, fileId] = PARTS.exec(path) ?? [];
  if (!pageId) throw errors.notFound();
  const place = { appId, pageId };
  const at = { ...place, blockId: blockId ?? null };
  if (what === "entries") return appEntryList(request, reader, at, personId);
  if (entryId && fileId) {
    return appFileContent(request, reader, at, entryId, fileId, personId);
  }
  if (entryId && !blockId) {
    return appEntryContent(reader, place, entryId, personId);
  }
  if (!what || !blockId) throw errors.notFound();
  const answer = what === "chart" ? appViewChart : appViewSummary;
  return answer(request, reader, { ...place, blockId }, personId);
}
