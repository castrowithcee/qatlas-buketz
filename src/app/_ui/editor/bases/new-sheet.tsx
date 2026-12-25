"use client";

import type { Editor } from "@tiptap/core";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  createPageBaseAction,
  previewPageBaseAction,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/actions";
import type { PageBaseReader, PageBaseReaders } from "@/lib/bases";
import { BASE_NAME_MAX_LENGTH } from "@/lib/bases/rules";
import { AccessLabel } from "../../access-label";
import { Button } from "../../button";
import { Segmented } from "../../choice";
import { Field, Notice } from "../../form";
import { flatList } from "../../property";
import { Sheet } from "../../sheet";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";
import { insertBase } from "./insert";

/** Makes a base for the page and puts it where the cursor stands. First it says who gets access. */
export function NewBaseSheet({
  editor,
  pageId,
}: {
  editor: Editor;
  pageId: string;
}) {
  const tool = useEditorValue(editor, openTool);
  return tool === "newBase" && <NewBase editor={editor} pageId={pageId} />;
}

const NO_ANSWER =
  "Keine Antwort. Prüfe die Verbindung und unter „Bases“, ob es die Base schon gibt.";

function NewBase({ editor, pageId }: { editor: Editor; pageId: string }) {
  const formId = useId();
  const [name, setName] = useState("Neue Base");
  const [access, setAccess] = useState<"place" | "me">("place");
  const [readers, setReaders] = useState<PageBaseReaders>();
  const [error, setError] = useState<string>();
  const [hasChanged, setHasChanged] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  useEffect(() => {
    let isStale = false;
    previewPageBaseAction(pageId).then(
      (answer) => {
        if (isStale) return;
        if (answer.status === "ok") setReaders(answer.readers);
        else setError(answer.message);
      },
      () => {
        if (!isStale) setError("Der Zugriff konnte nicht geladen werden.");
      },
    );
    return () => void (isStale = true);
  }, [pageId]);
  const list = useRef<HTMLDivElement>(null);
  // Away from the button: another Enter must not confirm what nobody has read yet.
  useEffect(() => {
    if (hasChanged) list.current?.focus();
  }, [hasChanged, readers]);

  const isReady = access === "me" || readers !== undefined;
  async function create(event: FormEvent) {
    event.preventDefault();
    if (isBusy || !isReady) return;
    setIsBusy(true);
    setError(undefined);
    setHasChanged(false);
    const answer = await createPageBaseAction({
      pageId,
      name,
      seen: access === "me" ? null : readers!.seen,
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    setIsBusy(false);
    if (answer.status === "refused") setError(answer.message);
    else if (answer.status === "changed") {
      setReaders(answer.readers);
      setHasChanged(true);
    } else if (openTool(editor.state) === "newBase") {
      insertBase(editor, answer.baseId, answer.viewId);
    }
  }

  const close = () => leaveTool(editor);
  return (
    <Sheet
      title="Neue Base"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Abbrechen</Button>
          <Button
            type="submit"
            form={formId}
            look="primary"
            disabled={!isReady}
          >
            {isBusy ? "Wird angelegt" : "Base anlegen"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        onSubmit={(event) => void create(event)}
        className="flex flex-col gap-4 text-sm"
      >
        <Field
          label="Name"
          data-autofocus
          autoFocus
          required
          autoComplete="off"
          maxLength={BASE_NAME_MAX_LENGTH}
          value={name}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setName(event.target.value)}
        />
        <Segmented
          label="Zugriff"
          name={`${formId}-access`}
          options={[
            { id: "place", label: "Wie am Ort dieser Seite" },
            { id: "me", label: "Nur ich" },
          ]}
          value={access}
          onChange={setAccess}
        />
        {error && <Notice tone="error">{error}</Notice>}
        {access === "me" ? (
          <p>
            Nur du erhältst Zugriff und verwaltest die Base.
            {!readers?.isPrivate && " Owner des Workspace sehen jede Base."}
          </p>
        ) : readers ? (
          <div
            ref={list}
            tabIndex={-1}
            className="flex flex-col gap-3"
            aria-label="Wer Zugriff erhält"
            role="group"
          >
            {hasChanged && (
              <Notice tone="error">
                Der Zugriff am Ort dieser Seite hat sich inzwischen geändert.
                Prüfe ihn und lege die Base dann an.
              </Notice>
            )}
            <Readers readers={readers} />
          </div>
        ) : (
          !error && <Notice>Der Zugriff wird geladen.</Notice>
        )}
        {readers?.isPrivate && <p>Sie liegt in deinem persönlichen Bereich.</p>}
        <p className="text-muted">
          Danach ist die Base unabhängig: Ändert sich später der Zugriff am Ort
          dieser Seite, bleibt er in der Base, wie er ist.
        </p>
      </form>
    </Sheet>
  );
}

const people = (count: number, external: number) =>
  `${count === 1 ? "1 Person" : `${count} Personen`}${external > 0 ? `, davon ${external} extern` : ""}`;

function detailsOf({ external, members, leadsManage }: PageBaseReader) {
  return [
    ...(external ? ["Gast, extern"] : []),
    ...(members ? [people(members.count, members.externalCount)] : []),
    ...(leadsManage === undefined
      ? []
      : [
          leadsManage
            ? "Verantwortlich: Die Leitung dieser Gruppe verwaltet mit"
            : "Ihre Leitung verwaltet die Base nicht mit, weil du nicht in der Gruppe bist",
        ]),
  ];
}

const LEFT_OUT = {
  role: "Die Rolle lässt sich in einer neuen Base nicht vergeben",
  account: "Lässt sich nicht übernehmen",
  share: "Nur die Seite ist geteilt, nicht ihr Ort",
};

function Readers({ readers }: { readers: PageBaseReaders }) {
  const { personCount, externalCount, leftOut, hiddenCount } = readers;
  return (
    <>
      <p role="status">
        {personCount === 0
          ? "Außer dir erhält niemand Zugriff. Du verwaltest die Base."
          : `Zugriff ${personCount === 1 ? "erhält" : "erhalten"} außer dir ${people(personCount, externalCount)}. Du verwaltest die Base.`}
      </p>
      <ul aria-label="Zugriff erhalten" className={flatList}>
        {readers.readers.map((reader) => (
          <li
            key={reader.id}
            className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2"
          >
            <AccessLabel {...reader} details={detailsOf(reader)} />
            <span className="text-muted wrap-anywhere">{reader.roleName}</span>
          </li>
        ))}
      </ul>
      {leftOut.length + hiddenCount > 0 && (
        <>
          <p>Keinen Zugriff erhalten:</p>
          <ul
            aria-label="Keinen Zugriff erhalten"
            className="list-disc pl-5 wrap-anywhere"
          >
            {leftOut.map(({ name, reason }, index) => (
              <li key={index}>
                {name}: {LEFT_OUT[reason]}
              </li>
            ))}
            {hiddenCount > 0 && (
              <li>
                {hiddenCount === 1
                  ? "Eine Gruppe, die du nicht siehst"
                  : `${hiddenCount} Gruppen, die du nicht siehst`}
                : {LEFT_OUT.share}
              </li>
            )}
          </ul>
        </>
      )}
    </>
  );
}
