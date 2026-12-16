"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Actor, actorLabel, ActorMark } from "../_ui/actor";
import { Button } from "../_ui/button";
import { Segmented } from "../_ui/choice";
import {
  FieldInput,
  formatFieldValue,
  isEmptyValue,
  type FieldDefinition,
  type FieldValue,
} from "../_ui/custom-field";
import { formatDate } from "../_ui/format";
import { Icon } from "../_ui/icons";
import { Menu } from "../_ui/menu";
import { SaveMark } from "../_ui/save-state";
import { Status, StatusMark } from "../_ui/status";
import { anna, PEOPLE, SECTIONS, STATUSES, statusOf, type Task } from "./data";
import { Markdown } from "./markdown";
import { SaveNotice } from "./save-notice";
import { usePrototype } from "./store";

const AREA =
  "border-control bg-surface w-full rounded-md border p-3 text-base leading-relaxed";

function Block({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-line flex flex-col gap-2 border-t pt-3">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-2">
        <h3 className="text-base font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function ClaimNotice({ task }: { task: Task }) {
  const { canEdit, editTask } = usePrototype();
  const { claim } = task;
  if (!claim) {
    if (!canEdit || statusOf(task.status).category !== "open") return null;
    return (
      <Button
        className="self-start"
        onClick={() =>
          editTask(
            task.id,
            {
              status: "arbeit",
              claim: { actor: anna, since: "gerade", left: 120, minutes: 120 },
            },
            "claim",
          )
        }
      >
        Aufgabe übernehmen
      </Button>
    );
  }
  return (
    <div className="border-line bg-surface flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
      <ActorMark actor={claim.actor} />
      <p className="min-w-0 flex-1 basis-48">
        <span className="font-medium">{actorLabel(claim.actor)}</span>
        <span className="text-muted block">
          bearbeitet die Aufgabe seit {claim.since}, noch {claim.left} Min.
          übernommen
        </span>
      </p>
      {canEdit && (
        <Button
          onClick={() => editTask(task.id, { claim: undefined }, "claim")}
        >
          Freigeben
        </Button>
      )}
    </div>
  );
}

function Description({ task }: { task: Task }) {
  const { canEdit, drafts, setDraft, editTask } = usePrototype();
  const key = `task:${task.id}:description`;
  const draft = drafts[key];
  return (
    <Block
      title="Beschreibung"
      action={
        canEdit &&
        draft === undefined && (
          <Button
            look="quiet"
            icon="edit"
            onClick={() => setDraft(key, task.description)}
          >
            Bearbeiten
          </Button>
        )
      }
    >
      <SaveNotice part={key} />
      {draft === undefined ? (
        task.description ? (
          <Markdown text={task.description} />
        ) : (
          <p className="text-muted text-sm">Noch keine Beschreibung.</p>
        )
      ) : (
        <>
          <textarea
            aria-label="Beschreibung"
            autoFocus
            rows={8}
            className={AREA}
            value={draft}
            onChange={(event) => setDraft(key, event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button look="quiet" onClick={() => setDraft(key, undefined)}>
              Verwerfen
            </Button>
            <Button
              look="primary"
              onClick={() => {
                editTask(task.id, { description: draft.trim() }, "description");
                setDraft(key, undefined);
              }}
            >
              Speichern
            </Button>
          </div>
        </>
      )}
    </Block>
  );
}

function FieldRow({
  field,
  value,
  part,
  required,
  onChange,
}: {
  field: FieldDefinition;
  value: FieldValue;
  part: string;
  required?: boolean;
  onChange: (value: FieldValue) => void;
}) {
  const { canEdit, saves } = usePrototype();
  const id = `field-${part}`;
  const missing = required && isEmptyValue(value);
  return (
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:items-center">
      <div className="flex flex-wrap items-center gap-x-2 text-sm">
        <label htmlFor={id} className="text-muted">
          {field.name}
        </label>
        {missing && canEdit && (
          <span className="text-notice text-xs">Pflichtfeld, fehlt</span>
        )}
        {saves[part]?.state !== "failed" && (
          <SaveMark compact state={saves[part]?.state} />
        )}
      </div>
      {canEdit ? (
        <FieldInput
          id={id}
          field={field}
          value={value}
          people={PEOPLE}
          onChange={onChange}
        />
      ) : (
        <p className="text-base">{formatFieldValue(field, value)}</p>
      )}
      {saves[part]?.state === "failed" && (
        <div className="sm:col-span-2">
          <SaveNotice part={part} />
        </div>
      )}
    </div>
  );
}

const OWN: (FieldDefinition & {
  id: "assignee" | "section" | "planned" | "deadline";
})[] = [
  { id: "assignee", name: "Zuständig", type: "person" },
  { id: "planned", name: "Geplant", type: "date" },
  { id: "deadline", name: "Deadline", type: "date" },
  {
    id: "section",
    name: "Abschnitt",
    type: "select",
    options: SECTIONS.map((name) => ({ id: name, name })),
  },
];

function Related({ title, tasks }: { title: string; tasks: Task[] }) {
  const { go } = usePrototype();
  if (tasks.length === 0) return null;
  return (
    <Block title={title}>
      <ul className="border-line bg-surface divide-line divide-y rounded-lg border">
        {tasks.map((task) => (
          <li key={task.id}>
            <button
              type="button"
              onClick={() => go({ aufgabe: task.id })}
              className="hover:bg-active flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm"
            >
              <StatusMark status={statusOf(task.status)} />
              <span className="sr-only">{statusOf(task.status).name}:</span>
              <span className="min-w-0 flex-1">{task.title}</span>
              <span className="text-muted text-xs">{task.id}</span>
            </button>
          </li>
        ))}
      </ul>
    </Block>
  );
}

function Activity({ task }: { task: Task }) {
  const { canEdit, drafts, setDraft, editTask } = usePrototype();
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const key = `task:${task.id}:comment`;
  const text = drafts[key] ?? "";
  return (
    <section className="border-line flex flex-col gap-4 border-t pt-4">
      {canEdit ? (
        <Segmented
          label="Kommentare oder Verlauf"
          value={tab}
          options={[
            { id: "comments", label: `Kommentare (${task.comments.length})` },
            { id: "history", label: "Verlauf" },
          ]}
          onChange={setTab}
        />
      ) : (
        <h3 className="text-base font-semibold">Kommentare</h3>
      )}
      {tab === "comments" || !canEdit ? (
        <>
          {task.comments.length === 0 && (
            <p className="text-muted text-sm">Noch keine Kommentare.</p>
          )}
          <ul className="flex flex-col gap-4">
            {task.comments.map((comment, at) => (
              <li key={at} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-x-3 text-sm font-medium">
                  <Actor actor={comment.actor} />
                  <span className="text-muted text-xs font-normal">
                    {comment.at}
                  </span>
                </div>
                <p className="text-base leading-relaxed">{comment.text}</p>
              </li>
            ))}
          </ul>
          <SaveNotice part={key} />
          {canEdit && (
            <form
              className="flex flex-col gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                editTask(
                  task.id,
                  {
                    comments: [
                      ...task.comments,
                      { actor: anna, at: "gerade eben", text: text.trim() },
                    ],
                  },
                  "comment",
                );
                setDraft(key, undefined);
              }}
            >
              <textarea
                aria-label="Neuer Kommentar"
                placeholder="Kommentar schreiben"
                rows={2}
                className={`${AREA} placeholder:text-muted`}
                value={text}
                onChange={(event) => setDraft(key, event.target.value)}
              />
              <Button
                type="submit"
                className="self-end"
                disabled={!text.trim()}
              >
                Senden
              </Button>
            </form>
          )}
        </>
      ) : (
        <ol className="flex flex-col gap-3">
          {task.history.map((entry, at) => (
            <li key={at} className="flex items-start gap-2 text-sm">
              <ActorMark actor={entry.actor} />
              <p className="min-w-0 flex-1 pt-1">
                <span className="font-medium">{actorLabel(entry.actor)}</span>{" "}
                {entry.text}
                <span className="text-muted block text-xs">{entry.at}</span>
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Covers the screen on a phone, stands beside the content on wide screens. */
export function TaskPanel({ task }: { task: Task }) {
  const store = usePrototype();
  const { go, canEdit, tasks, documents, fields, editTask } = store;
  const heading = useRef<HTMLHeadingElement>(null);
  const [title, setTitle] = useState(task.title);
  const key = `task:${task.id}`;
  useEffect(() => {
    heading.current?.focus();
    return () => document.getElementById(`open-${task.id}`)?.focus();
  }, [task.id]);

  const close = () => go({ aufgabe: undefined });
  const parent = tasks.find((t) => t.id === task.parent);
  const linked = documents.filter((d) => task.documents.includes(d.id));
  const status = statusOf(task.status);

  return (
    <aside
      aria-label={`Aufgabe ${task.id}`}
      onKeyDown={(event) => {
        // A menu or dialog in front takes its own Escape.
        if (
          event.key === "Escape" &&
          !document.querySelector(":popover-open, dialog[open]")
        ) {
          close();
        }
      }}
      className="bg-ground lg:border-line fixed inset-0 z-20 flex [scrollbar-width:thin] flex-col overflow-y-auto overscroll-contain lg:sticky lg:top-0 lg:h-dvh lg:border-l"
    >
      <header className="bg-ground border-line sticky top-0 z-10 flex min-h-12 flex-wrap items-center gap-x-2 border-b px-1 pt-[env(safe-area-inset-top)]">
        <Button look="quiet" icon="back" onClick={close}>
          Zurück
        </Button>
        <h2
          ref={heading}
          tabIndex={-1}
          className="text-muted flex-1 text-sm whitespace-nowrap outline-none"
        >
          <span className="sr-only">Aufgabe </span>
          {task.id}
        </h2>
        <span className="pr-3">
          <SaveMark state={store.saveStateOf(key)} />
        </span>
      </header>
      <div className="flex flex-col gap-4 p-4 pb-[max(2rem,env(safe-area-inset-bottom))]">
        {parent && (
          <button
            type="button"
            className="text-muted -my-2 self-start text-left text-sm underline"
            onClick={() => go({ aufgabe: parent.id })}
          >
            Teil von: {parent.title}
          </button>
        )}
        {canEdit ? (
          <textarea
            aria-label="Titel"
            rows={Math.ceil(title.length / 26)}
            className="hover:bg-surface focus:bg-surface -mx-2 field-sizing-content resize-none rounded-md px-2 py-1.5 text-xl font-semibold wrap-break-word hyphens-auto"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.currentTarget.blur();
            }}
            onBlur={() => {
              const next = title.trim();
              if (!next) setTitle(task.title);
              else if (next !== task.title) {
                editTask(task.id, { title: next }, "title");
              }
            }}
          />
        ) : (
          <p className="text-xl font-semibold">{task.title}</p>
        )}
        <SaveNotice part={`${key}:title`} />
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {canEdit ? (
            <Menu
              label={`Status: ${status.name}. Ändern`}
              value={task.status}
              items={STATUSES.map((s) => ({
                id: s.id,
                label: <Status status={s} />,
              }))}
              onSelect={(id) => store.setStatus(task, id)}
            >
              <Status status={status} />
            </Menu>
          ) : (
            <Status status={status} />
          )}
          {task.milestone && (
            <span className="inline-flex items-center gap-1.5">
              <Icon name="milestone" />
              Meilenstein
            </span>
          )}
        </div>
        <SaveNotice part={`${key}:status`} />
        <ClaimNotice task={task} />
        <SaveNotice part={`${key}:claim`} />

        <Description task={task} />

        <Block title="Termine und Felder">
          <div className="flex flex-col gap-3">
            {OWN.map((field) => (
              <FieldRow
                key={field.id}
                field={field}
                part={`${key}:${field.id}`}
                value={task[field.id]}
                onChange={(value) =>
                  editTask(task.id, { [field.id]: value }, field.id)
                }
              />
            ))}
            {fields.map((field) => (
              <FieldRow
                key={field.id}
                field={field}
                required={field.required}
                part={`${key}:field:${field.id}`}
                value={task.fields[field.id]}
                onChange={(value) =>
                  editTask(
                    task.id,
                    { fields: { ...task.fields, [field.id]: value } },
                    `field:${field.id}`,
                  )
                }
              />
            ))}
          </div>
        </Block>

        <Related
          title="Teilaufgaben"
          tasks={tasks.filter((t) => t.parent === task.id)}
        />
        <Related
          title="Hängt ab von"
          tasks={tasks.filter((t) => task.dependsOn.includes(t.id))}
        />

        <Block title="Dokumente">
          {linked.length === 0 ? (
            <p className="text-muted text-sm">Kein Dokument verknüpft.</p>
          ) : (
            <ul className="border-line bg-surface divide-line divide-y rounded-lg border">
              {linked.map((document) => (
                <li key={document.id}>
                  <button
                    type="button"
                    onClick={() =>
                      go({
                        ansicht: "dokumente",
                        dokument: document.id,
                        aufgabe: undefined,
                        modus: undefined,
                      })
                    }
                    className="hover:bg-active flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm"
                  >
                    <Icon name="document" />
                    <span className="min-w-0 flex-1">{document.title}</span>
                    <span className="text-muted text-xs">{document.type}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Block>

        <Activity task={task} />
        {!canEdit && (
          <p className="text-muted text-sm">
            Zuletzt geändert am {formatDate(task.changed, true)}
          </p>
        )}
      </div>
    </aside>
  );
}
