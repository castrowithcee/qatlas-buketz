"use client";

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Notice, SubmitButton } from "@/app/_ui/form";
import { ItemDeleted } from "@/app/_ui/item-deleted";
import {
  dropPageData,
  OfferedTexts,
  OwnTexts,
  takeOwnTexts,
  UNAVAILABLE,
  type OwnText,
} from "@/app/_ui/own-text";
import { loseDescription } from "@/app/_ui/open-pages";
import { taskKey, useUnsent } from "@/app/_ui/use-save";
import { collabTaskName } from "@/lib/pages/collab-protocol";
import {
  restoreTaskAction,
  type RestoreAnswer,
} from "../../einstellungen/papierkorb/actions";
import { forgetDeletion } from "../../einstellungen/papierkorb/last-deletion";
import type { Control } from "../values";
import { enteredText } from "./entered-text";
import { LostInput } from "./lost-input";
import { Hidden, NO_ANSWER, useSend } from "./use-send";

type Place = { accountId: string; projectId: string; taskId: string };

const TellTorn = createContext(() => {});

/** In the place of a section whose data was gone already while the rest of the task was not. */
export function TornStand() {
  const tell = useContext(TellTorn);
  useLayoutEffect(tell);
  return null;
}

/**
 * Keeps an open task on the screen when a refresh does not find it any more. While it lies in the
 * trash and may be restored, its last state stays, only to be read. The server tells nothing else
 * about it. In every other case it goes, and only what the person had entered is offered.
 */
export function TaskStand({
  found,
  canEdit = true,
  controls,
  trash,
  isOver = false,
  children,
  ...place
}: Place & {
  found: boolean;
  /** Whether a found task can be changed. If not, what was entered is only offered. */
  canEdit?: boolean;
  /** Names what was entered. */
  controls: Control[];
  /** Of the task in the trash. Null when it is not there or the account may not restore it. */
  trash: { version: number } | null;
  /** In a sheet, which then says itself that there is no task. */
  isOver?: boolean;
  /** The task, or what answers with 404. */
  children: ReactNode;
}) {
  const [stand, setStand] = useState(found ? { children, controls } : null);
  const [before, setBefore] = useState(stand);
  const [seen, setSeen] = useState(stand?.children);
  const [lost, setLost] = useState(false);
  if (found) {
    if (seen !== children) {
      setSeen(children);
      setBefore(stand);
      setStand({ children, controls });
      setLost(false);
    }
  } else if (!trash && (stand || (isOver && !lost))) {
    setStand(null);
    setBefore(null);
    setLost(true);
  }
  const prefix = taskKey(place.accountId, place.projectId, place.taskId);
  const deleted = !found && trash !== null;

  const frame = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLElement>(null);
  const wasDeleted = useRef(deleted);
  const focused = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // The one that was open before may have been read further down.
    const sheet = frame.current?.closest("dialog");
    if (sheet) frame.current!.parentElement!.scrollTop = 0;
  }, []);
  useLayoutEffect(() => {
    if (deleted === wasDeleted.current || !frame.current) return;
    wasDeleted.current = deleted;
    const at = document.activeElement;
    const within = frame.current.contains(at);
    // Elsewhere, such as in the view beside the task, the focus stays.
    const free = within || !at || at.contains(frame.current);
    if (deleted) {
      focused.current = within ? (at as HTMLElement) : null;
      if (free) notice.current!.focus();
      // Such as the confirmation of a deletion: its buttons are disabled with the rest.
      for (const sheet of frame.current.querySelectorAll("dialog[open]")) {
        sheet.dispatchEvent(new Event("cancel", { cancelable: true }));
      }
    } else if (free) {
      const back = focused.current;
      (back?.isConnected ? back : frame.current).focus();
    }
  }, [deleted]);

  if (lost) return <Unavailable {...place} prefix={prefix} />;
  if (!stand && !(isOver && deleted)) return children;
  return (
    <div
      ref={frame}
      tabIndex={-1}
      className="flex min-w-0 flex-1 flex-col gap-4"
    >
      {deleted && (
        <section
          ref={notice}
          tabIndex={-1}
          aria-label="Gelöschte Aufgabe"
          className="border-control rounded-box flex flex-col gap-3 border p-3"
        >
          <DeletedNotice
            {...place}
            version={trash.version}
            prefix={prefix}
            controls={stand?.controls ?? []}
          />
        </section>
      )}
      {found && !canEdit && (
        <ReadOnlyInputs prefix={prefix} controls={controls} />
      )}
      {/* Always there: another element would drop the state of everything in it. */}
      <fieldset role="none" disabled={deleted} className="contents">
        <TellTorn
          value={() => {
            if (before) setStand(before);
          }}
        >
          <ItemDeleted value={deleted}>{stand?.children}</ItemDeleted>
        </TellTorn>
      </fieldset>
    </div>
  );
}

/** What was entered before the right to edit ended. It is back in its place with the right. */
function ReadOnlyInputs({
  prefix,
  controls,
}: {
  prefix: string;
  controls: Control[];
}) {
  // Comments have a right of their own.
  const inputs = useUnsent(prefix).filter(
    ({ name }) => !name.startsWith("comment"),
  );
  if (inputs.length === 0) return null;
  return (
    <LostInput controls={controls} inputs={inputs} prefix={prefix}>
      Du darfst diese Aufgabe nicht mehr bearbeiten. Deine Eingaben sind nicht
      gespeichert. Kopiere sie, wenn du sie noch brauchst.
    </LostInput>
  );
}

function DeletedNotice({
  projectId,
  taskId,
  version,
  prefix,
  controls,
}: Place & { version: number; prefix: string; controls: Control[] }) {
  const entered = useUnsent(prefix);
  const restore = useSend<RestoreAnswer>(
    async (previous, form) => {
      const answer = await restoreTaskAction(previous, form);
      if (answer.status === "restored") forgetDeletion(projectId, taskId);
      return answer;
    },
    () => ({ status: "refused", message: NO_ANSWER, taskId, gone: [] }),
  );
  return (
    <>
      <Notice tone="error">Diese Aufgabe wurde gelöscht.</Notice>
      <form {...restore.form}>
        <Hidden fields={{ projectId, taskId, version: String(version) }} />
        <SubmitButton busy={restore.busy}>Wiederherstellen</SubmitButton>
      </form>
      {restore.answer?.status === "refused" && (
        <Notice tone="error">{restore.answer.message}</Notice>
      )}
      {entered.length > 0 && (
        <>
          <p className="text-sm">
            Noch nicht gespeichert. Nach dem Wiederherstellen steht es wieder in
            den Eingaben.
          </p>
          <OwnTexts
            texts={entered.map((input) => enteredText(controls, input))}
          />
        </>
      )}
    </>
  );
}

function Unavailable({
  accountId,
  taskId,
  prefix,
}: Place & { prefix: string }) {
  const [texts, setTexts] = useState<OwnText[]>([]);
  useEffect(() => {
    const own = takeOwnTexts(prefix);
    // Taking them changes the store, so it cannot happen while rendering.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTexts((all) => [...all, ...own]);
    dropPageData();
    void loseDescription(accountId, collabTaskName(taskId), "gone");
  }, [accountId, taskId, prefix]);
  return (
    <div className="flex flex-col gap-4">
      <div role="alert">
        <h2 className="text-base font-semibold">{UNAVAILABLE}</h2>
      </div>
      <OfferedTexts texts={texts} />
    </div>
  );
}
