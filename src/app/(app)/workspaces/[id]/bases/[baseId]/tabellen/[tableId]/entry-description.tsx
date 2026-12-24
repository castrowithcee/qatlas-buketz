"use client";

import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/app/_ui/button";
import { loadEntryTitlesAction } from "@/app/_ui/editor/actions";
import { previewsFrom } from "@/app/_ui/editor/links/source";
import { MarkdownField } from "@/app/_ui/editor/markdown-field";
import { mentionsFrom } from "@/app/_ui/editor/mention-search";
import { findFrom } from "@/app/_ui/editor/reference-search";
import { Notice } from "@/app/_ui/form";
import { SaveBar, SaveLook } from "@/app/_ui/save-state";
import { sectionHeading } from "@/app/_ui/section";
import { discardUnsent, useSave, useSaved } from "@/app/_ui/use-save";
import type { BaseEntry } from "@/lib/bases";
import { DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";
import {
  readEntryDescriptionAction,
  saveEntryDescriptionAction,
} from "../../../description-actions";
import { entryName } from "./entry-text";
import {
  descriptionName,
  inputsKey,
  useSource,
  type EntryText,
} from "./source";
import { LostTexts } from "./value-host";

/** Without typing for this long the text is saved. */
export const PAUSE_MS = 1_000;

/** A description as the server has rendered it for reading. */
export type ReadText = { revision: number; content: ReactNode };

type Described = BaseEntry &
  Required<Pick<BaseEntry, "description" | "descriptionRevision">>;

/**
 * The description of the open entry. Who may edit it writes in it at once, and it saves itself. Everybody
 * else reads it.
 */
export function EntryDescription({
  entry,
  isLocked,
  read,
  hasFailed,
}: {
  entry: BaseEntry;
  /** The entry is deleted: its text stays as it is until it is back. */
  isLocked: boolean;
  /** Of this entry, when the page came with it. */
  read: ReadText | null;
  /** The last request of the page came to nothing. */
  hasFailed: boolean;
}) {
  const { canEdit, reload } = useSource();
  const isLoaded = entry.descriptionRevision !== undefined;
  return (
    <div id="beschreibung" className="flex min-w-0 flex-col gap-2">
      {!isLoaded ? (
        <>
          <Head />
          {hasFailed ? (
            <div className="flex flex-wrap items-center gap-2">
              <Notice tone="error">
                Die Beschreibung wurde nicht geladen.
              </Notice>
              <Button onClick={reload}>Erneut versuchen</Button>
            </div>
          ) : (
            <Waiting />
          )}
        </>
      ) : canEdit || isLocked ? (
        <EditedText
          entry={entry as Described}
          isLocked={isLocked}
          read={read}
        />
      ) : (
        <ReadOnlyText entry={entry as Described} read={read} />
      )}
    </div>
  );
}

const Heading = () => <h3 className={sectionHeading}>Beschreibung</h3>;
const Head = () => (
  <div className="flex min-h-11 items-center">
    <Heading />
  </div>
);
/** Told when something begins to stand in for a text that is still being loaded, and when that ends. */
export const WaitContext = createContext<(by: 1 | -1) => void>(() => {});

/** As high as the empty editor. */
function Waiting() {
  const wait = useContext(WaitContext);
  useLayoutEffect(() => {
    wait(1);
    return () => wait(-1);
  }, [wait]);
  return (
    <div className="min-h-24">
      <span className="sr-only">Die Beschreibung wird geladen</span>
    </div>
  );
}

const useTextKey = ({ id }: BaseEntry) =>
  inputsKey(useSource().place) + descriptionName(id);

function EditedText({
  entry,
  isLocked,
  read,
}: {
  entry: Described;
  isLocked: boolean;
  read: ReadText | null;
}) {
  const { place, put, find } = useSource();
  const { id, description, descriptionRevision } = entry;
  const save = useSave<EntryText>({
    key: useTextKey(entry),
    value: { text: description, revision: descriptionRevision },
    version: descriptionRevision,
    async send({ text }, base) {
      const { workspaceId, baseId, tableId } = place;
      const answer = await saveEntryDescriptionAction(
        { workspaceId, baseId, tableId },
        { entryId: id, text, revision: base.revision },
      );
      if (answer.entry) put(answer.entry, true);
      else if (answer.status === "refused" && answer.current) {
        // What stays when the own text is given up.
        const { text, revision } = answer.current;
        put(
          {
            ...(find(id) ?? entry),
            description: text,
            descriptionRevision: revision,
          },
          true,
        );
      }
      return answer;
    },
  });
  const { text } = save.value;
  const { state, unsent, sending } = save;
  const isConflict = save.current !== undefined;
  const canSave = unsent && !isConflict && !isLocked;

  // One that failed waits for the next change, for the connection or for the person.
  const isDue = canSave && !sending && state !== "failed";
  const send = useEffectEvent(() => {
    if (canSave) save.save();
  });
  useEffect(() => {
    if (!isDue) return;
    const timer = setTimeout(() => send(), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [isDue, text]);
  useEffect(() => {
    const leave = () => {
      if (document.visibilityState === "hidden") send();
    };
    const back = () => send();
    document.addEventListener("visibilitychange", leave);
    window.addEventListener("online", back);
    return () => {
      document.removeEventListener("visibilitychange", leave);
      window.removeEventListener("online", back);
      // It is closed, or another entry takes its place.
      send();
    };
  }, []);

  const box = useRef<HTMLDivElement>(null);
  const [tools] = useState(() => ({
    previews: previewsFrom("workspace", place.workspaceId),
    mentions: mentionsFrom("base_entry", id),
    findTargets: findFrom("base_entry", id),
  }));
  const isRendered = read?.revision === descriptionRevision && text !== "";
  return (
    <div
      ref={box}
      tabIndex={-1}
      onBlur={({ relatedTarget }) => {
        if (isDue && !box.current!.contains(relatedTarget)) save.save();
      }}
      className="flex min-w-0 flex-col gap-2 [&_.ProseMirror]:min-h-24"
    >
      {save.message && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            save.save();
          }}
        >
          <SaveBar
            save={save}
            trigger={box}
            current={save.current?.text || "Leer"}
            own={text || "Leer"}
          />
        </form>
      )}
      <MarkdownField
        name="description"
        label="Beschreibung"
        plain
        head={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Heading />
            <SaveLook state={sending ? "saving" : (state ?? "confirmed")} />
          </div>
        }
        until={
          isRendered ? (
            <div className="min-h-24">{read.content}</div>
          ) : (
            <Waiting />
          )
        }
        value={text}
        onChange={(next) =>
          save.edit({ text: next, revision: save.confirmed.revision })
        }
        maxLength={DESCRIPTION_MAX_LENGTH}
        rows={6}
        disabled={isLocked}
        placeholder="Tippe, um eine Beschreibung zu ergänzen."
        loadTitles={(targets) => loadEntryTitlesAction(id, targets)}
        {...tools}
      />
    </div>
  );
}

function ReadOnlyText({
  entry,
  read,
}: {
  entry: Described;
  read: ReadText | null;
}) {
  const { place, fields, people } = useSource();
  const { id, description, descriptionRevision: revision } = entry;
  const [loaded, setLoaded] = useState(read);
  const [hasFailed, setFailed] = useState(false);
  const isCurrent = loaded?.revision === revision;
  const { workspaceId, baseId, tableId } = place;
  useEffect(() => {
    if (isCurrent) return;
    let isGone = false;
    readEntryDescriptionAction({ workspaceId, baseId, tableId }, id).then(
      (answer) => {
        if (!isGone && answer) setLoaded(answer);
      },
      () => {
        if (!isGone) setFailed(true);
      },
    );
    return () => void (isGone = true);
  }, [isCurrent, workspaceId, baseId, tableId, id, revision]);

  // Written before the right to do so ended.
  const key = useTextKey(entry);
  const saved = useSaved<EntryText>({
    key,
    value: { text: description, revision },
    version: revision,
  });
  return (
    <>
      <Head />
      {saved.unsent && (
        <LostTexts
          title={entryName(entry, fields, people)}
          texts={[{ label: "Beschreibung", text: saved.value.text }]}
          onDiscard={() => discardUnsent(key)}
        />
      )}
      {loaded ? (
        loaded.content
      ) : hasFailed ? (
        <p className="text-sm wrap-anywhere whitespace-pre-wrap">
          {description}
        </p>
      ) : (
        <Waiting />
      )}
    </>
  );
}
