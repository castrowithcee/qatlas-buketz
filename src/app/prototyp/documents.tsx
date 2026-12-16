"use client";

import { useState } from "react";
import { Actor, actorLabel } from "../_ui/actor";
import { Button } from "../_ui/button";
import { formatDate } from "../_ui/format";
import { Icon } from "../_ui/icons";
import { StatusMark } from "../_ui/status";
import { statusOf, type ProjectDocument } from "./data";
import { diffLines, type DiffLine } from "./diff";
import { Markdown } from "./markdown";
import { SaveNotice } from "./save-notice";
import { joinSections, splitSections } from "./sections";
import { usePrototype } from "./store";

const headingOf = (section: string) =>
  /^# (.+)/.exec(section)?.[1] ?? "Einleitung";

export function Documents() {
  const { documents, place } = usePrototype();
  const open = documents.find((d) => d.id === place.dokument);
  return open ? <DocumentPage key={open.id} document={open} /> : <Overview />;
}

function Overview() {
  const { documents, go, canEdit, tasks } = usePrototype();
  return (
    <>
      <h1 className="text-2xl font-semibold">
        Dokumente{" "}
        <span className="text-muted text-sm font-normal tabular-nums">
          {documents.length}
        </span>
      </h1>
      <ul className="border-line bg-surface divide-line divide-y rounded-lg border">
        {documents.map((document) => {
          const latest = document.versions.at(-1)!;
          const links = tasks.filter((t) => t.documents.includes(document.id));
          return (
            <li key={document.id}>
              <button
                type="button"
                onClick={() => go({ dokument: document.id })}
                className="hover:bg-active flex w-full items-center gap-3 rounded-lg px-4 py-3 text-left"
              >
                <Icon name="document" className="size-5" />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-medium">
                    {document.title}
                  </span>
                  <span className="text-muted flex flex-wrap gap-x-3 text-[0.8125rem]">
                    <span>{document.type}</span>
                    <span>
                      {links.length}{" "}
                      {links.length === 1 ? "Aufgabe" : "Aufgaben"}
                    </span>
                    <span>
                      {canEdit
                        ? `Version ${latest.number} von ${actorLabel(latest.actor)}, ${latest.at}`
                        : `geändert am ${formatDate(document.changed)}`}
                    </span>
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function DocumentPage({ document }: { document: ProjectDocument }) {
  const { go, place, canEdit, tasks } = usePrototype();
  const latest = document.versions.at(-1)!;
  const versions = canEdit && place.modus === "versionen";
  const links = tasks.filter((t) => t.documents.includes(document.id));
  return (
    <article className="@container flex flex-col gap-4">
      <Button
        look="quiet"
        icon="back"
        className="-ml-3 self-start"
        onClick={() =>
          go(versions ? { modus: undefined } : { dokument: undefined })
        }
      >
        {versions ? document.title : "Dokumente"}
      </Button>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">
            {versions ? "Versionen vergleichen" : document.title}
          </h1>
          {!versions && (
            <div className="text-muted mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span>{document.type}</span>
              {canEdit ? (
                <>
                  <span>Version {latest.number}</span>
                  <Actor actor={latest.actor} />
                  <span>{latest.at}</span>
                </>
              ) : (
                <span>
                  Zuletzt geändert am {formatDate(document.changed, true)}
                </span>
              )}
            </div>
          )}
        </div>
        {canEdit && !versions && (
          <Button onClick={() => go({ modus: "versionen" })}>
            Versionen ({document.versions.length})
          </Button>
        )}
      </header>
      <SaveNotice part={`document:${document.id}`} />
      <div
        className={`grid grid-cols-1 items-start gap-6 ${versions ? "@4xl:grid-cols-[20rem_minmax(0,1fr)]" : "@4xl:grid-cols-[minmax(0,3fr)_minmax(0,1fr)]"}`}
      >
        {versions ? (
          <Versions key={latest.number} document={document} />
        ) : (
          <Text document={document} />
        )}
        {!versions && links.length > 0 && (
          <section className="flex flex-col gap-2">
            <h2 className="text-base font-semibold">Verknüpfte Aufgaben</h2>
            <ul className="border-line bg-surface divide-line divide-y rounded-lg border">
              {links.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    id={`open-${task.id}`}
                    onClick={() => go({ aufgabe: task.id })}
                    className="hover:bg-active flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <StatusMark status={statusOf(task.status)} />
                    <span className="sr-only">
                      {statusOf(task.status).name}:
                    </span>
                    <span className="min-w-0 flex-1">{task.title}</span>
                    <span className="text-muted text-xs">{task.id}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </article>
  );
}

/** Reads the document; every section can be edited on its own, like an agent would. */
function Text({ document }: { document: ProjectDocument }) {
  const { canEdit, drafts, setDraft, saveDocument } = usePrototype();
  const latest = document.versions.at(-1)!;
  const sections = splitSections(latest.text);
  const whole = `document:${document.id}:all`;

  function editor(key: string, name: string, save: (text: string) => void) {
    return (
      <div className="flex flex-col gap-2">
        <textarea
          aria-label={name}
          autoFocus
          rows={10}
          className="border-control bg-surface field-sizing-content min-h-40 w-full rounded-md border p-3 text-base leading-relaxed"
          value={drafts[key]}
          onChange={(event) => setDraft(key, event.target.value)}
        />
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p className="text-muted flex-1 text-sm">
            Beruht auf Version {latest.number}. Überschriften beginnen mit #,
            Listen mit -, fett steht zwischen **.
          </p>
          <Button look="quiet" onClick={() => setDraft(key, undefined)}>
            Verwerfen
          </Button>
          <Button
            look="primary"
            onClick={() => {
              save((drafts[key] ?? "").trim());
              setDraft(key, undefined);
            }}
          >
            Als Version {latest.number + 1} speichern
          </Button>
        </div>
      </div>
    );
  }

  if (canEdit && drafts[whole] !== undefined) {
    return editor(whole, document.title, (text) =>
      saveDocument(document.id, text, "Ganzes Dokument bearbeitet"),
    );
  }
  return (
    <div className="border-line bg-surface rounded-lg border px-4 py-2 sm:px-6">
      {canEdit && (
        <Button
          look="quiet"
          icon="edit"
          className="-ml-3"
          onClick={() => setDraft(whole, latest.text)}
        >
          Ganzes Dokument bearbeiten
        </Button>
      )}
      {sections.map((section, at) => {
        const key = `document:${document.id}:${at}`;
        const name = headingOf(section);
        return (
          <section
            key={at}
            className="border-line border-t py-3 first:border-0"
          >
            {canEdit && drafts[key] !== undefined ? (
              editor(key, `Abschnitt ${name}`, (text) =>
                saveDocument(
                  document.id,
                  joinSections(sections.map((s, i) => (i === at ? text : s))),
                  `Abschnitt „${name}“ bearbeitet`,
                ),
              )
            ) : (
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <Markdown text={section} />
                </div>
                {canEdit && (
                  <Button
                    look="quiet"
                    icon="edit"
                    label={`Abschnitt ${name} bearbeiten`}
                    className="text-muted -mr-3"
                    onClick={() => setDraft(key, section)}
                  />
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function Versions({ document }: { document: ProjectDocument }) {
  const { saveDocument, go } = usePrototype();
  const { versions } = document;
  const latest = versions.at(-1)!;
  const [from, setFrom] = useState(Math.max(1, latest.number - 1));
  const [to, setTo] = useState(latest.number);
  const older = versions[from - 1]!;
  const newer = versions[to - 1]!;
  const lines = diffLines(older.text, newer.text);
  const changed = lines.some((line) => line.kind !== "same");

  const picker = (
    label: string,
    value: number,
    onChange: (n: number) => void,
  ) => (
    <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
      {label}
      <select
        className="border-control bg-surface w-full rounded-md border px-3 text-base"
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      >
        {versions.toReversed().map((version) => (
          <option key={version.number} value={version.number}>
            {version.number}
            {version === latest ? " (aktuell)" : ""}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex gap-3">
          {picker("Von Version", from, setFrom)}
          {picker("Bis Version", to, setTo)}
        </div>
        <dl className="grid gap-3 text-sm">
          {[older, newer].map((version, at) => (
            <div key={at} className="flex flex-col gap-1">
              <dt className="font-medium">
                Version {version.number}: {version.note}
              </dt>
              <dd className="text-muted flex flex-wrap items-center gap-x-3">
                <Actor actor={version.actor} />
                {version.at}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        <div className="border-line bg-surface overflow-hidden rounded-lg border py-2 text-base leading-relaxed">
          {!changed && (
            <p className="text-muted px-4 py-2 text-sm">
              Beide Versionen haben denselben Text.
            </p>
          )}
          {groupLines(lines).map((group, at) =>
            group.length > 2 && group[0]!.kind === "same" ? (
              <details key={at}>
                <summary className="text-muted hover:bg-active min-h-11 cursor-pointer px-4 py-2.5 text-sm">
                  {group.length} unveränderte Zeilen
                </summary>
                {group.map((line, i) => (
                  <Line key={i} line={line} />
                ))}
              </details>
            ) : (
              group.map((line, i) => <Line key={`${at}:${i}`} line={line} />)
            ),
          )}
        </div>
        {older !== latest && (
          <Button
            className="self-start"
            icon="retry"
            onClick={() => {
              saveDocument(
                document.id,
                older.text,
                `Version ${older.number} wiederhergestellt`,
              );
              go({ modus: undefined });
            }}
          >
            Version {older.number} als neue Version wiederherstellen
          </Button>
        )}
      </div>
    </>
  );
}

/** Neighbouring lines that are all unchanged, or all changed. */
function groupLines(lines: DiffLine[]): DiffLine[][] {
  const groups: DiffLine[][] = [];
  for (const line of lines) {
    const last = groups.at(-1);
    if (last && (last[0]!.kind === "same") === (line.kind === "same")) {
      last.push(line);
    } else {
      groups.push([line]);
    }
  }
  return groups;
}

function Line({ line }: { line: DiffLine }) {
  const look = {
    same: { sign: "", tone: "", name: "" },
    removed: {
      sign: "−",
      tone: "bg-negative-soft text-negative",
      name: "Entfernt: ",
    },
    added: {
      sign: "+",
      tone: "bg-positive-soft text-positive",
      name: "Neu: ",
    },
  }[line.kind];
  return (
    <p className={`flex gap-2 px-3 py-1 ${look.tone}`}>
      <span aria-hidden="true" className="w-4 shrink-0 text-center">
        {look.sign}
      </span>
      <span className="min-w-0">
        <span className="sr-only">{look.name}</span>
        {line.words.map((word, i) =>
          word.kind === "same" || line.words.length === 1 ? (
            <span key={i}>{word.text}</span>
          ) : word.kind === "removed" ? (
            <del key={i} className="font-semibold">
              {word.text}
            </del>
          ) : (
            <ins key={i} className="font-semibold">
              {word.text}
            </ins>
          ),
        )}
      </span>
    </p>
  );
}
