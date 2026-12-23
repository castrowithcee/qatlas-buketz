"use client";

import { useActionState, useState } from "react";
import { Actor } from "@/app/_ui/actor";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { OlderButton } from "@/app/_ui/older-button";
import { ChangeCard, Sides, TitleChange } from "@/app/_ui/page-comparison";
import { RestoreDisclosure } from "@/app/_ui/restore-disclosure";
import { useOlder } from "@/app/_ui/use-older";
import { VersionCard } from "@/app/_ui/version-card";
import type { DiffBlock, DiffLine } from "@/lib/diff";
import type { CommentTarget } from "../comment-actions";
import { SafeMarkdown } from "../markdown";
import {
  olderVersionsOfTaskAction,
  versionsAction,
  type VersionsAnswer,
} from "../version-actions";
import type { VersionItem, VersionView } from "./version-data";

/**
 * The earlier versions of title and description. With `version` it opens that one from the entry
 * of the history which wrote it, else the list.
 */
export function TaskVersions({
  target,
  canEdit,
  version,
}: {
  target: CommentTarget;
  canEdit: boolean;
  version?: number;
}) {
  const [answer, action, busy] = useActionState(versionsAction, null);
  const isOpen = answer !== null;
  return (
    <form
      action={action}
      data-versions={version ?? "all"}
      aria-busy={busy}
      className="flex min-w-0 flex-col items-start gap-2"
    >
      <input type="hidden" name="workspaceId" value={target.workspaceId} />
      <input type="hidden" name="projectId" value={target.projectId} />
      <input type="hidden" name="taskId" value={target.taskId} />
      <Button
        type="submit"
        look="quiet"
        name="do"
        value={
          isOpen
            ? "close"
            : version === undefined
              ? "open"
              : `show:${version}:previous`
        }
        aria-expanded={isOpen}
        disabled={busy}
      >
        {isOpen
          ? "Fassungen schließen"
          : version === undefined
            ? "Fassungen"
            : "Fassung ansehen"}
      </Button>
      {answer?.message && !answer.chosen && (
        <Notice tone={answer.message.tone}>{answer.message.text}</Notice>
      )}
      {answer?.chosen && (
        <Chosen
          key={answer.chosen.number}
          chosen={answer.chosen}
          message={answer.message}
          taskVersion={answer.taskVersion!}
          canEdit={canEdit}
          busy={busy}
        />
      )}
      {version === undefined && answer?.list && (
        <List target={target} first={answer.list} busy={busy} />
      )}
    </form>
  );
}

type Part = NonNullable<NonNullable<VersionsAnswer>["list"]>;

const asList = ({ items, next }: Part) => ({
  items: items.map((version) => ({ id: String(version.number), version })),
  next,
});

function List({
  target,
  first,
  busy,
}: {
  target: CommentTarget;
  first: Part;
  busy: boolean;
}) {
  const [shown, setShown] = useState(() => ({
    part: first,
    list: asList(first),
  }));
  if (shown.part !== first) setShown({ part: first, list: asList(first) });
  const list = useOlder(shown.list, async (after) => {
    const older = await olderVersionsOfTaskAction(target, after);
    return older && asList(older);
  });
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <ol aria-label="Fassungen" className="flex flex-col gap-2 text-sm">
        {list.items.map(({ id, version }) => (
          <VersionCard key={id}>
            <p className="font-medium">
              Fassung {version.number}
              {version.number === first.current && " (aktuell)"}
            </p>
            <Meta version={version} />
            <Button
              type="submit"
              name="do"
              value={`show:${version.number}:current`}
              aria-label={`Fassung ${version.number} ansehen`}
              disabled={busy}
              className="self-start"
            >
              Ansehen
            </Button>
          </VersionCard>
        ))}
      </ol>
      <OlderButton list={list}>Ältere Fassungen laden</OlderButton>
    </div>
  );
}

function Meta({ version }: { version: VersionItem }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      {version.actors.map((actor, index) => (
        <Actor key={index} actor={actor} />
      ))}
      {version.actors.length === 0 && <span>Urheber unbekannt</span>}
      <time dateTime={version.createdAt ?? undefined} className="text-muted">
        {version.time}
      </time>
    </div>
  );
}

function Chosen({
  chosen,
  message,
  taskVersion,
  canEdit,
  busy,
}: {
  chosen: VersionView;
  message: NonNullable<VersionsAnswer>["message"];
  taskVersion: number;
  canEdit: boolean;
  busy: boolean;
}) {
  const { number, comparison, isCurrent } = chosen;
  const compare = (against: "current" | "previous", label: string) => (
    <Button
      type="submit"
      name="do"
      value={`show:${number}:${against}`}
      aria-pressed={comparison?.against === against}
      disabled={busy}
      className="aria-pressed:font-semibold aria-pressed:underline"
    >
      {label}
    </Button>
  );
  return (
    <section
      aria-label={`Fassung ${number}`}
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <h4 className="font-semibold">
        Fassung {number}
        {isCurrent && " (aktuell)"}
      </h4>
      <div className="text-sm">
        <Meta version={chosen} />
      </div>
      <div className="flex flex-wrap gap-2">
        {!isCurrent && compare("current", "Mit der aktuellen vergleichen")}
        {chosen.hasPrevious &&
          compare("previous", "Mit der vorherigen vergleichen")}
      </div>
      {comparison ? (
        <>
          <p className="text-muted text-sm">
            Vorher: Fassung {comparison.from}. Nachher:{" "}
            {comparison.to === null
              ? "jetziger Stand"
              : `Fassung ${comparison.to}`}
            .
          </p>
          {comparison.titles && (
            <TitleChange
              title={[
                { change: "removed", text: comparison.titles.from },
                { change: "same", text: " " },
                { change: "added", text: comparison.titles.to },
              ]}
            />
          )}
          {!comparison.titles && comparison.blocks.length === 0 && (
            <p>Am Titel und an der Beschreibung hat sich nichts geändert.</p>
          )}
          <ol aria-label="Unterschiede" className="flex flex-col gap-2">
            {comparison.blocks.map((block, index) => (
              <Hunk key={index} block={block} />
            ))}
          </ol>
        </>
      ) : (
        <p className="text-muted text-sm">
          Das ist die erste Fassung, es gibt keine Vorgängerin.
        </p>
      )}
      <details className="border-line rounded-box border px-3">
        <summary className="min-h-target cursor-pointer content-center font-medium">
          Inhalt dieser Fassung
        </summary>
        <div className="flex flex-col gap-2 pb-3">
          <p className="font-semibold break-words">{chosen.title}</p>
          {chosen.description ? (
            <SafeMarkdown>{chosen.description}</SafeMarkdown>
          ) : (
            <p className="text-muted text-sm">Keine Beschreibung.</p>
          )}
        </div>
      </details>
      {/* Next to the button it answers. */}
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {canEdit && !isCurrent && (
        <RestoreDisclosure>
          <div className="flex flex-col items-start gap-2 pb-3 text-sm">
            <input type="hidden" name="taskVersion" value={taskVersion} />
            <p>
              Die Aufgabe bekommt wieder Titel und Beschreibung dieser Fassung.
              Status und Felder bleiben. Der jetzige Stand bleibt als Fassung
              erhalten.
            </p>
            <Button
              type="submit"
              look="primary"
              name="do"
              value={`restore:${number}`}
              disabled={busy}
            >
              Fassung wiederherstellen
            </Button>
          </div>
        </RestoreDisclosure>
      )}
    </section>
  );
}

/** The changed lines of the Markdown source with those around them. */
function Hunk({ block }: { block: DiffBlock }) {
  const side = (other: DiffLine["type"]) => {
    const lines = block.lines.filter(({ type }) => type !== other);
    if (lines.length === 0) return null;
    return (
      <div className="page-content page-compare break-words whitespace-pre-wrap">
        {lines.map(({ type, text }, index) => {
          const shown = text || "(leere Zeile)";
          return (
            <div key={index}>
              {type === "added" ? (
                <ins>{shown}</ins>
              ) : type === "removed" ? (
                <del>{shown}</del>
              ) : (
                shown
              )}
            </div>
          );
        })}
      </div>
    );
  };
  return (
    <ChangeCard
      change="changed"
      heading={`Geändert: Beschreibung ab Zeile ${block.newStart}`}
    >
      <Sides before={side("added")} after={side("removed")} />
    </ChangeCard>
  );
}
