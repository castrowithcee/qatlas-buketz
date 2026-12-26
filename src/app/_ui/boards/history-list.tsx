"use client";

import Link from "next/link";
import { actorLabel } from "@/lib/tasks/actor-label";
import { Actor } from "../actor";
import { olderBoardVersionsAction } from "../board-version-actions";
import { OlderButton } from "../older-button";
import { versionName, versionTime } from "../page-version-meta";
import { useOlder } from "../use-older";
import type { BoardVersionPart } from "./history-data";

/** A picture of a board or of one of its versions, drawn by the API. */
export function BoardPicture({
  src,
  alt,
  className,
}: {
  src: string;
  alt: string;
  className: string;
}) {
  return (
    // The edge is not part of the picture, which changes its colours in the dark.
    <span
      className={`border-line block shrink-0 overflow-hidden border ${className}`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="board-picture size-full max-h-[70dvh] object-contain"
      />
    </span>
  );
}

const ENTRY =
  "border-rule hover:bg-raise aria-[current]:bg-raise flex gap-3 border-t py-2.5";

function Entry({
  href,
  isCurrent,
  src,
  alt,
  children,
}: {
  href: string;
  isCurrent: boolean;
  src: string;
  alt: string;
  children: React.ReactNode;
}) {
  return (
    <li>
      <Link
        replace
        scroll={false}
        prefetch={false}
        href={href}
        aria-current={isCurrent ? "true" : undefined}
        className={ENTRY}
      >
        <BoardPicture
          src={src}
          alt={alt}
          className="rounded-control h-16 w-24"
        />
        <span className="flex min-w-0 flex-col gap-0.5 text-sm wrap-anywhere">
          {children}
        </span>
      </Link>
    </li>
  );
}

/** The versions of a board, the newest first, each with its picture. */
export function BoardVersionList({
  boardId,
  path,
  svg,
  first,
  hidesPast,
  now,
  chosen,
}: {
  boardId: string;
  /** Of the history. */
  path: string;
  /** The address of the pictures, without the part for one version. */
  svg: string;
  first: BoardVersionPart;
  /** Whether some of them are from another place, where the reader may not see them. */
  hidesPast: boolean;
  /** The current content, when no version holds it: the address of its picture. */
  now: string | null;
  /** The number that is shown, null for the current content. */
  chosen: number | null;
}) {
  const list = useOlder(first, olderBoardVersionsAction.bind(null, boardId));
  return (
    <div className="flex flex-col gap-3">
      {list.items.length === 0 && (
        <p className="text-muted">
          {hidesPast
            ? "Noch gibt es keine Fassung, die du sehen kannst."
            : "Noch gibt es keine Fassung."}
        </p>
      )}
      <ol aria-label="Fassungen">
        {now !== null && (
          <Entry
            href={`${path}?fassung=jetzt`}
            isCurrent={chosen === null}
            src={now}
            alt="Jetziger Stand"
          >
            <span className="font-semibold">Jetziger Stand</span>
          </Entry>
        )}
        {list.items.map((version) => (
          <Entry
            key={version.id}
            href={`${path}?fassung=${version.number}`}
            isCurrent={chosen === version.number}
            src={`${svg}/${version.number}/svg`}
            alt={`Fassung vom ${versionTime(version)}`}
          >
            <span className="font-semibold">{versionTime(version)}</span>
            {version.actors.length === 1 ? (
              <Actor actor={version.actors[0]!} />
            ) : (
              <span>{version.actors.map(actorLabel).join(", ")}</span>
            )}
            <span className="text-muted">{versionName(version)}</span>
          </Entry>
        ))}
      </ol>
      <OlderButton list={list}>Ältere Fassungen laden</OlderButton>
    </div>
  );
}
