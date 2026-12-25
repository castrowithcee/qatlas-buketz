import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Actor } from "@/lib/auth/actor";
import { API_V1_PREFIX, boardPath, historyPath } from "@/lib/auth/routes";
import { getBoard, listBoardVersions, type BoardPlace } from "@/lib/boards";
import { listFilePlaces } from "@/lib/files";
import { buttonClass } from "../button";
import { HistoryBack } from "../history/history-link";
import { HistoryPanes } from "../history/history-panes";
import { HiddenPast } from "../history/history-view";
import { numberOf, type Query } from "../history/items";
import { Icon } from "../icons";
import { pageCreation } from "../place-pages";
import { VersionMeta, versionTime } from "../page-version-meta";
import { Disclosure } from "../section";
import { boardVersions, versionItem } from "./history-data";
import { RestoreBoardVersion, SaveBoardVersionForm } from "./history-forms";
import { BoardPicture, BoardVersionList } from "./history-list";

/**
 * The history of a board. With a place the calling page has checked it and its workspace; without
 * one it is opened among the boards of the workspace. Without the right to the history it is not
 * there.
 */
export async function BoardHistory({
  actor,
  workspaceId,
  place,
  boardId,
  query,
}: {
  actor: Actor;
  workspaceId: string;
  place: BoardPlace | null;
  boardId: string;
  query: Query;
}) {
  const board = await getBoard(actor, boardId, [
    "id",
    "name",
    "version",
    "revision",
    "projectId",
    "teamspaceId",
    "personalId",
  ]);
  if (!board) notFound();
  const lies: BoardPlace = board.projectId
    ? { kind: "project", id: board.projectId }
    : board.teamspaceId
      ? { kind: "teamspace", id: board.teamspaceId }
      : { kind: "personal", id: board.personalId! };
  if (place && lies.id !== place.id.toLowerCase()) {
    redirect(historyPath(boardPath(workspaceId, lies, board.id!)));
  }
  // The address of the workspace must not show a board of another one.
  if (
    !place &&
    !(await listFilePlaces(actor, workspaceId)).some(({ id }) => id === lies.id)
  ) {
    notFound();
  }
  const [first, creation] = await Promise.all([
    boardVersions(actor, board.id!, null),
    pageCreation(actor, lies.kind, lies.id),
  ]);
  if (!first || !creation) notFound();

  const href = boardPath(workspaceId, place && lies, board.id!);
  const path = historyPath(href);
  const api = `${API_V1_PREFIX}boards/${board.id}`;
  const newest = first.items[0];
  const isCurrent = (version: (typeof first.items)[number]) =>
    version.number === newest?.number &&
    version.revision === board.revision &&
    version.boardName === board.name;
  const current =
    newest && isCurrent(newest)
      ? null
      : `${api}/svg?v=${board.revision}-${board.version}`;

  const asked = query.fassung;
  const wanted =
    asked === undefined || asked === "jetzt"
      ? null
      : (numberOf(asked) ?? notFound());
  let shown = null;
  if (wanted !== null) {
    const list = await listBoardVersions(actor, board.id!, {
      descending: false,
      limit: 1,
      after: wanted - 1,
    });
    if (list.status !== "ok" || list.items[0]?.number !== wanted) notFound();
    shown = versionItem(list.items[0]);
  } else if (current === null) shown = newest!;

  return (
    <div data-flush data-wide className="flex min-w-0 flex-col">
      <header className="border-rule flex min-h-12 min-w-0 items-center gap-1.5 border-b px-1 py-1 md:px-4">
        <HistoryBack
          href={href}
          label={`Zurück zu ${board.name}`}
          className={buttonClass("quiet", "square")}
        >
          <Icon name="back" />
        </HistoryBack>
        <h1 className="font-[650]">Verlauf</h1>
        <HistoryBack
          href={href}
          className="text-muted hover:text-fg min-h-target ml-1 flex min-w-0 items-center gap-1.5 text-sm"
        >
          <span className="truncate">{board.name}</span>
        </HistoryBack>
      </header>
      <div className="@container min-w-0">
        <HistoryPanes
          label="Fassung"
          isComparing={asked !== undefined}
          list={
            <div className="flex flex-col gap-3 p-4 pb-10 md:px-6">
              {creation.canCreate && (
                <Disclosure
                  summary="Aktuellen Stand sichern"
                  summaryClass="inline-flex text-sm"
                >
                  <SaveBoardVersionForm boardId={board.id!} />
                </Disclosure>
              )}
              {first.hidden && <HiddenPast />}
              <BoardVersionList
                boardId={board.id!}
                path={path}
                svg={`${api}/versions`}
                first={first}
                hidesPast={first.hidden}
                now={current}
                chosen={shown?.number ?? null}
              />
            </div>
          }
        >
          {asked !== undefined && (
            <Link
              replace
              scroll={false}
              href={path}
              className={`${buttonClass("quiet")} -ml-3 self-start @min-[53.75rem]:hidden`}
            >
              <Icon name="back" />
              Zur Liste
            </Link>
          )}
          {shown ? (
            <>
              <VersionMeta version={shown} />
              {shown.boardName !== board.name && (
                <p className="text-muted text-sm wrap-anywhere">
                  Name in dieser Fassung: {shown.boardName}
                </p>
              )}
              <BoardPicture
                key={shown.number}
                src={`${api}/versions/${shown.number}/svg`}
                alt={`Board in der Fassung vom ${versionTime(shown)}`}
                className="rounded-box"
              />
              {creation.canCreate && !isCurrent(shown) && (
                <RestoreBoardVersion
                  key={`restore-${shown.number}`}
                  boardId={board.id!}
                  number={shown.number}
                  when={versionTime(shown)}
                />
              )}
            </>
          ) : (
            current && (
              <>
                <p className="text-muted text-sm">
                  Jetziger Stand. Er steht als Fassung hier, sobald er gesichert
                  ist.
                </p>
                <BoardPicture
                  src={current}
                  alt="Board im jetzigen Stand"
                  className="rounded-box"
                />
              </>
            )
          )}
        </HistoryPanes>
      </div>
    </div>
  );
}
