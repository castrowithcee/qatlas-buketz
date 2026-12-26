import { notFound } from "next/navigation";
import {
  cleanupPath,
  filePath,
  filesPath,
  placeTrashPath,
  TRASH_PATH,
} from "@/lib/auth/routes";
import { listDispensableFiles } from "@/lib/files/dispensable";
import { previewFileDeletion } from "@/lib/files/trash";
import { QUIET_DAYS, type DispensableList } from "@/lib/files/rules";
import { listFilePlaces } from "@/lib/files";
import { ENTRIES_PER_PART, MAX_PARTS } from "./address";
import { cleanupQuery, readCleanup } from "./cleanup-address";
import { CLEANUP_LISTS } from "./cleanup-lists";
import { CleanupView } from "./cleanup-view";
import { usagePath } from "./usage-path";
import { Frame, Page, type Where } from "./views";

const DAY_MS = 86_400_000;

/** Days from now until then, null without an end. */
const daysUntil = (until: string | null) =>
  until === null ? null : Math.round((Date.parse(until) - Date.now()) / DAY_MS);

const countsSince = (day: string) =>
  Date.now() - Date.parse(`${day}T00:00:00Z`) >= QUIET_DAYS * DAY_MS;

/** 404 for whoever does not manage the place, or as an owner the workspace. */
export async function CleanupPage({
  query,
  ...where
}: Where & { query: URLSearchParams }) {
  const { actor, workspaceId, place } = where;
  const address = readCleanup(query);
  const { list, parts, after } = address;
  const scope = place ?? { kind: "workspace" as const, id: workspaceId };
  const read = (limit: number, from: typeof after) =>
    listDispensableFiles(actor, scope, { list, limit, after: from });
  const found = await read(parts * ENTRIES_PER_PART, after);
  if (found.status !== "ok") notFound();
  // Further on only the first part tells the total.
  const first = after ? await read(1, null) : found;
  const total = first.status === "ok" ? first.total : undefined;
  const one = found.items[0];
  const preview =
    one && list !== "old_versions"
      ? await previewFileDeletion(actor, [one.id])
      : null;
  const places = await listFilePlaces(actor, workspaceId);

  const base = cleanupPath(workspaceId, place);
  const start = base + cleanupQuery({ list, parts: 1, after: null });
  const lists = Object.fromEntries(
    CLEANUP_LISTS.map(({ id }) => [
      id,
      base + cleanupQuery({ list: id, parts: 1, after: null }),
    ]),
  ) as Record<DispensableList, string>;
  return (
    <Frame {...where} places={places} home={null} current={null}>
      <Page place={place}>
        <CleanupView
          // Another list starts without a selection.
          key={start}
          list={list}
          rows={found.items.map((file) => ({
            ...file,
            href: filePath(workspaceId, place, file.id),
            uses: {
              ...file.uses,
              items: file.uses.items.map((use) => ({
                ...use,
                href: usagePath(workspaceId, use),
              })),
            },
          }))}
          summary={total ?? { files: 0, size: 0 }}
          opensSince={found.opensSince}
          listsSomething={countsSince(found.opensSince)}
          keepsDays={
            preview?.status === "ok"
              ? daysUntil(preview.restorableUntil)
              : undefined
          }
          withPlace={place === null}
          lists={lists}
          filesHref={filesPath(workspaceId, place)}
          trashHref={place ? placeTrashPath(place.id) : TRASH_PATH}
          more={
            found.next && parts < MAX_PARTS
              ? base + cleanupQuery({ ...address, parts: parts + 1 })
              : null
          }
          next={
            found.next &&
            base + cleanupQuery({ list, parts: 1, after: found.next })
          }
          start={after && start}
        />
      </Page>
    </Frame>
  );
}
