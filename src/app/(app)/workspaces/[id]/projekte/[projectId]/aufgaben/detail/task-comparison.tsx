import { Actor } from "@/app/_ui/actor";
import type { CompareView } from "@/app/_ui/history/history-view";
import { DiffHunk } from "@/app/_ui/diff-hunk";
import { TitleChange } from "@/app/_ui/page-comparison";
import { SafeMarkdown } from "../markdown";
import { compareTexts, type TaskText } from "./version-data";

/** Two versions of title and description: what differs, or what one of them says. */
export function TaskComparison({
  from,
  to,
  view,
}: {
  /** Null without a version before. */
  from: TaskText | null;
  to: TaskText;
  view: CompareView;
}) {
  const shown = view === "from" && from ? from : to;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 text-sm">
        <span className="font-semibold">{shown.name}</span>
        {shown.actors.map((actor, index) => (
          <Actor key={index} actor={actor} />
        ))}
        {shown.actors.length === 0 && (
          <span className="text-muted">
            {shown.number === null
              ? "Noch nicht als Fassung gesichert"
              : "Urheber unbekannt"}
          </span>
        )}
      </div>
      {view === "changes" && from ? (
        <Changes from={from} to={to} />
      ) : (
        <div className="flex flex-col gap-2">
          <p className="font-semibold wrap-anywhere">{shown.title}</p>
          {shown.description ? (
            <SafeMarkdown>{shown.description}</SafeMarkdown>
          ) : (
            <p className="text-muted text-sm">Keine Beschreibung.</p>
          )}
        </div>
      )}
    </>
  );
}

function Changes({ from, to }: { from: TaskText; to: TaskText }) {
  const { titles, blocks } = compareTexts(from, to);
  return (
    <>
      <p className="text-muted text-sm">
        Verglichen mit: {from.name}. Neues ist unterstrichen, Entferntes
        durchgestrichen.
      </p>
      {titles && (
        <TitleChange
          title={[
            { change: "removed", text: titles.from },
            { change: "same", text: " " },
            { change: "added", text: titles.to },
          ]}
        />
      )}
      {!titles && blocks.length === 0 && (
        <p>Am Titel und an der Beschreibung hat sich nichts geändert.</p>
      )}
      <ol aria-label="Unterschiede" className="flex flex-col gap-2">
        {blocks.map((block, index) => (
          <DiffHunk
            key={index}
            block={block}
            heading={`Geändert: Beschreibung ab Zeile ${block.newStart}`}
          />
        ))}
      </ol>
    </>
  );
}
