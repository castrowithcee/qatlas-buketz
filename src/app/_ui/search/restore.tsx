"use client";

import Link from "next/link";
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  baseFieldsPath,
  baseTablePath,
  boardPath,
  filePath,
  pagePath,
  taskPath,
} from "@/lib/auth/routes";
import type { RestoreTarget } from "@/lib/search";
import type { SearchKind } from "@/lib/search/kinds";
import type { EndingShares } from "@/lib/shares";
import type { PublicChange } from "@/lib/shares/public-moving";
import { Button } from "../button";
import { EndingSharesNote } from "../ending-shares";
import { Notice } from "../form";
import { Menu, type MenuItem } from "../menu";
import type { ShownFiles } from "../moving-files";
import { MovingFiles } from "../moving-files-note";
import { HistoryReaders, LosingReaders, NewReaders } from "../new-readers";
import { reloadPlace } from "../page-tree-store";
import { placeLabel } from "../place-names";
import { PublicChangeNote } from "../public-change-note";
import { Sheet } from "../sheet";
import { RowSwipe } from "../swipe-row";
import { Sign } from "../symbol";
import { offerUndo } from "../undo";
import { TRASH_KINDS } from "./address";
import { hitPath, type ShownHit } from "./hit";

export type Restoration = {
  kind: SearchKind;
  id: string;
  workspaceId: string;
  version: number;
  /** Without it, back to where it was. */
  targetId?: string;
  /** The preview that is confirmed, needed with a target. */
  seen?: string;
  /** Whether the files that stay behind are copied for the target. */
  copyLeft?: boolean;
  /** Of a table, a field or an entry of a base: the table only for the last two. */
  within?: { baseId: string; tableId?: string };
};

export type RestorePreview = {
  status: "preview";
  seen: string;
  /** How many come back along. */
  below: number;
  newReaders: Parameters<typeof NewReaders>[0]["readers"];
  releasesAssignee: boolean;
  /** Only of pages. */
  losingReaders?: Parameters<typeof LosingReaders>[0]["readers"];
  /** Only of pages that go to another place. */
  files?: ShownFiles;
  /** Only of pages: who sees earlier versions and the history for the first time. */
  newHistoryReaders?: Parameters<typeof HistoryReaders>[0]["readers"];
  endingShares?: EndingShares;
  publicChange?: PublicChange;
  /** Whether somebody who saw it before does not see the target. Only of files. */
  losesAccess?: boolean;
  /** Why it has to be confirmed again. */
  message?: string;
};

export type RestoreRefusal = {
  status: "refused";
  message: string;
  /** It is not in the trash of the account any more. */
  gone?: true;
  /** The version to base another attempt on. */
  version?: number;
};

export type TrashActions = {
  restore: (
    input: Restoration,
  ) => Promise<
    | { status: "restored"; version: number; notes?: string[] }
    | RestorePreview
    | RestoreRefusal
  >;
  /** Puts back into the trash what `restore` took out, with the version it had then. */
  takeBack: (
    input: Pick<Restoration, "kind" | "id" | "version" | "within">,
  ) => Promise<{ ok: boolean; message: string }>;
  preview: (input: Restoration) => Promise<RestorePreview | RestoreRefusal>;
  /** Null when they cannot be read. */
  targets: (workspaceId: string) => Promise<RestoreTarget[] | null>;
};

const NO_ANSWER: RestoreRefusal = {
  status: "refused",
  message:
    "Der Server hat nicht geantwortet. Prüfe die Verbindung und deine Anmeldung und versuche es erneut.",
};

const LINK =
  "min-h-target text-accent inline-flex items-center font-[550] underline";
const GROUPS = {
  project: "Projekte",
  teamspace: "Teamspaces",
  personal: "Persönliche Bereiche",
  base: "Bases",
};

const inBase = ({ kind }: Pick<ShownHit, "kind">) =>
  kind === "base_table" || kind === "base_field" || kind === "base_entry";

const restorationOf = (hit: ShownHit): Restoration => ({
  kind: hit.kind,
  id: hit.id,
  workspaceId: hit.workspace.id,
  version: hit.deletion!.version,
  ...(inBase(hit) && {
    within: { baseId: hit.place!.id, tableId: hit.parent?.id },
  }),
});

const isPlace = ({ kind }: ShownHit) =>
  kind === "project" || kind === "teamspace" || kind === "base";
/** What only comes back where it was. */
const hasNoTarget = ({ kind }: ShownHit) =>
  TRASH_KINDS[kind]?.places.length === 0;

/** Where a restored table, field or entry is. */
function basePagePath(hit: ShownHit) {
  const path = hit.kind === "base_field" ? baseFieldsPath : baseTablePath;
  const tableId = hit.kind === "base_table" ? hit.id : hit.parent!.id;
  return path(hit.workspace.id, hit.place!.id, tableId);
}

/** "An anderem Ort": the places are read when the menu opens. */
function TargetMenu({
  hit,
  look,
  load,
  onChoose,
}: {
  hit: ShownHit;
  look: "row" | "preview";
  load: TrashActions["targets"];
  onChoose: (target: RestoreTarget) => void;
}) {
  const [targets, setTargets] = useState<RestoreTarget[] | null>();
  const former = new Set(hit.deletion!.places.map(({ id }) => id));
  const { places } = TRASH_KINDS[hit.kind]!;
  const shown = places.flatMap((kind) =>
    (targets ?? []).filter(
      (target) =>
        target.kind === kind &&
        // A task only moves into a project that may take tasks of others, or where it was.
        (hit.kind !== "task" || target.shareable || former.has(target.id)),
    ),
  );
  const note = (label: string): MenuItem[] => [
    { id: "", label, disabled: true },
  ];
  const items: MenuItem[] =
    targets === undefined
      ? note("Wird geladen…")
      : targets === null
        ? note("Die Orte lassen sich nicht laden.")
        : shown.length === 0
          ? note("Es gibt keinen Ort, an dem du bearbeiten darfst.")
          : shown.map(({ id, kind, name }) => ({
              id,
              text: name,
              sign: <Sign kind={kind} id={id} />,
              group: GROUPS[kind],
              label: former.has(id) ? (
                <>
                  {placeLabel(kind, name)}{" "}
                  <span className="text-muted">(bisher)</span>
                </>
              ) : (
                placeLabel(kind, name)
              ),
            }));
  const name = `An anderem Ort wiederherstellen: ${hit.title}`;
  return (
    <Menu
      label={name}
      items={items}
      {...(look === "row"
        ? { icon: "chevron" as const, className: "max-md:size-[44px]!" }
        : { children: "An anderem Ort" })}
      onSelect={(id) => onChoose(shown.find((target) => target.id === id)!)}
      onToggle={(open) => {
        if (!open) return;
        void load(hit.workspace.id)
          .catch(() => null)
          .then(setTargets);
      }}
    />
  );
}

/** What restoring in another place does, confirmed before it happens. */
function RestoreSheet({
  hit,
  target,
  actions,
  onConfirm,
  onClose,
}: {
  hit: ShownHit;
  target: RestoreTarget;
  actions: TrashActions;
  onConfirm: (
    confirmed: Pick<Restoration, "seen" | "copyLeft">,
  ) => Promise<RestorePreview | RestoreRefusal | null>;
  onClose: () => void;
}) {
  const [answer, setAnswer] = useState<RestorePreview | RestoreRefusal>();
  const [busy, setBusy] = useState(false);
  const [copyLeft, setCopyLeft] = useState(false);
  // Asked once, when the sheet opens.
  const [asked] = useState(() => ({
    ...restorationOf(hit),
    targetId: target.id,
  }));
  const { preview } = actions;
  useEffect(() => {
    let open = true;
    void preview(asked)
      .catch(() => NO_ANSWER)
      .then((next) => open && setAnswer(next));
    return () => {
      open = false;
    };
  }, [preview, asked]);
  const shown = answer?.status === "preview" ? answer : undefined;
  const files = shown?.files;
  const canCopy = !!files && files.copyable > 0 && !files.isTooMuchToCopy;
  const words = TRASH_KINDS[hit.kind]!.below;
  const { places, hiddenPlaces, deletedWith } = hit.deletion!;
  const leaves =
    hit.kind === "task" &&
    (hiddenPlaces > 0 || places.some(({ id }) => id !== target.id));
  return (
    <Sheet
      title={`„${hit.title}“ wiederherstellen`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          {shown && (
            // Not disabled while it waits: that would lose the focus.
            <Button
              look="primary"
              aria-busy={busy}
              onClick={async () => {
                if (busy) return;
                setBusy(true);
                const next = await onConfirm({
                  seen: shown.seen,
                  copyLeft: copyLeft && canCopy,
                });
                setBusy(false);
                if (!next) return;
                // Changed meanwhile: what was shown can be confirmed again.
                const again =
                  next.status === "refused" && next.version !== undefined;
                setAnswer(again ? { ...shown, message: next.message } : next);
              }}
            >
              {busy ? "Wird gesendet…" : "Jetzt wiederherstellen"}
            </Button>
          )}
        </>
      }
    >
      {answer?.message && <Notice tone="error">{answer.message}</Notice>}
      {!answer && <p role="status">Wird geladen…</p>}
      <div aria-live="polite" className="text-sm">
        {shown && (
          <section
            aria-label="Vorschau"
            className="border-line rounded-box flex flex-col gap-2 border p-3"
          >
            <p className="wrap-anywhere">
              Kommt nach „{target.name}“
              {shown.below === 0 || !words
                ? "."
                : `, mit ${shown.below} ${words[shown.below === 1 ? 0 : 1]}.`}
            </p>
            <NewReaders readers={shown.newReaders} />
            {shown.losingReaders &&
              (shown.losingReaders.length > 0 ||
                !shown.endingShares?.total) && (
                <LosingReaders readers={shown.losingReaders} />
              )}
            {!!shown.newHistoryReaders?.length && (
              <HistoryReaders readers={shown.newHistoryReaders} />
            )}
            {shown.endingShares && <EndingSharesNote {...shown.endingShares} />}
            {shown.publicChange && <PublicChangeNote {...shown.publicChange} />}
            {shown.losesAccess && (
              <p>
                Wer den bisherigen Ort sieht, aber den neuen nicht, sieht sie
                nicht mehr. Das gilt auch dort, wo sie verwendet wird.
              </p>
            )}
            {files && (
              <MovingFiles
                files={files}
                copyLeft={copyLeft}
                onCopyLeft={setCopyLeft}
              />
            )}
            {shown.releasesAssignee && (
              <p>
                Eine zuständige Person kann dort nicht bearbeiten und wird
                ausgetragen.
              </p>
            )}
            {leaves && <p>Danach ist sie nur noch in diesem Projekt.</p>}
            {deletedWith && (
              <p>Was darüber lag, bleibt im Papierkorb. Es kommt nicht mit.</p>
            )}
          </section>
        )}
      </div>
    </Sheet>
  );
}

/** The version of a file says nothing of its deletion, the time does, if the account may see it. */
const deletionKey = ({ id, deletion }: ShownHit) =>
  `${id}:${deletion?.version ?? ""}:${deletion?.deletedAt ?? ""}`;

type Done =
  | {
      hit: ShownHit;
      /** Null for a place, which is nowhere but itself. */
      place: { id: string; name: string } | null;
      href: string;
      notes?: string[];
    }
  | { message: string };

/**
 * Restoring the deleted ones among the hits: their buttons, the preview for another place and what
 * is said afterwards. `box` is the element around the hits, where the focus goes on.
 */
export function useRestore(
  actions: TrashActions,
  hits: ShownHit[],
  box: RefObject<HTMLElement | null>,
) {
  // By deletion: what is deleted again is a hit again.
  const [gone, setGone] = useState<string[]>([]);
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [chosen, setChosen] = useState<{
    hit: ShownHit;
    target: RestoreTarget;
  }>();
  const [done, setDone] = useState<Done>();
  const [next, setNext] = useState<{ id?: string }>();
  const [busy, setBusy] = useState<string>();
  const sending = useRef(false);
  const message = useRef<HTMLDivElement>(null);

  const items = hits
    .filter((hit) => !gone.includes(deletionKey(hit)))
    .map((hit) =>
      hit.deletion && versions[hit.id]! > hit.deletion.version
        ? {
            ...hit,
            deletion: { ...hit.deletion, version: versions[hit.id]! },
          }
        : hit,
    );

  // After the row and with it the focused button are gone.
  useEffect(() => {
    if (!next) return;
    const row = [
      ...(box.current?.querySelectorAll<HTMLElement>("[data-hit]") ?? []),
    ].find((element) => element.dataset.hit === next.id);
    (row ?? message.current)?.focus();
  }, [next, box]);

  function drop(hit: ShownHit) {
    const at = items.findIndex(({ id }) => id === hit.id);
    setGone((before) => [...before, deletionKey(hit)]);
    setNext({ id: items[at + 1]?.id });
    setChosen(undefined);
  }

  /** The preview or refusal that the sheet has to show, null when there is nothing left to show. */
  async function send(
    hit: ShownHit,
    target?: RestoreTarget,
    confirmed?: Pick<Restoration, "seen" | "copyLeft">,
    canUndo = false,
  ) {
    if (sending.current) return null;
    sending.current = true;
    setBusy(hit.id);
    setDone(undefined);
    const answer = await actions
      .restore({
        ...restorationOf(hit),
        ...(target && { targetId: target.id, ...confirmed }),
      })
      .catch(() => NO_ANSWER);
    sending.current = false;
    setBusy(undefined);
    if (answer.status === "restored") {
      const undoable = () => {
        if (!canUndo) return;
        const { version } = answer;
        const { kind, id, title } = hit;
        const { within } = restorationOf(hit);
        offerUndo({
          text: [`„${title}“ ist wiederhergestellt.`, ...(notes ?? [])].join(
            " ",
          ),
          undo: async () => {
            const back = await actions.takeBack({
              kind,
              id,
              version,
              within,
            });
            if (back.ok && kind === "page") reloadPlace(place.id);
            return back;
          },
        });
      };
      const place = target ?? hit.place!;
      const { notes } = answer;
      if (inBase(hit)) {
        drop(hit);
        setDone({ hit, place, href: basePagePath(hit), notes });
        undoable();
        return null;
      }
      if (isPlace(hit)) {
        drop(hit);
        setDone({
          hit,
          place: null,
          href: hitPath({ ...hit, deletion: null })!,
        });
        undoable();
        return null;
      }
      const { id: workspaceId } = hit.workspace;
      let href = taskPath(workspaceId, place.id, hit.id);
      if (hit.kind === "file") {
        href = filePath(workspaceId, place, hit.id);
      } else if (hit.kind !== "task" && place.kind !== "base") {
        const { kind, id } = place;
        const path = hit.kind === "board" ? boardPath : pagePath;
        href = path(workspaceId, { kind, id }, hit.id);
        if (hit.kind === "page") reloadPlace(id);
      }
      drop(hit);
      setDone({ hit, place, href });
      undoable();
      return null;
    }
    if (answer.status === "preview") {
      if (target || !hit.place) return answer;
      // It becomes public where it was: the sheet shows that first.
      const { id, name } = hit.place;
      // Pages lie in no base.
      const kind = hit.place.kind as RestoreTarget["kind"];
      setChosen({ hit, target: { id, name, kind, shareable: false } });
      return null;
    }
    if (answer.version !== undefined) {
      setVersions((before) => ({ ...before, [hit.id]: answer.version! }));
    }
    if (answer.gone) {
      drop(hit);
      setDone({ message: answer.message });
      return null;
    }
    if (!target) setDone({ message: answer.message });
    return answer;
  }

  return {
    items,
    actionsOf(hit: ShownHit, look: "row" | "preview"): ReactNode {
      if (!hit.deletion || !TRASH_KINDS[hit.kind]) return null;
      return (
        <>
          <Button
            look={look === "preview" ? "primary" : "secondary"}
            compact={look === "row"}
            icon="restore"
            label={`Wiederherstellen: ${hit.title}`}
            aria-busy={busy === hit.id}
            aria-disabled={busy !== undefined}
            onClick={() => void send(hit)}
          >
            Wiederherstellen
          </Button>
          {!hasNoTarget(hit) && (
            <TargetMenu
              hit={hit}
              look={look}
              load={actions.targets}
              onChoose={(target) => setChosen({ hit, target })}
            />
          )}
          {look === "row" && (
            <RowSwipe
              right={{
                icon: "restore",
                label: "Wiederherstellen",
                run: () => void send(hit, undefined, undefined, true),
              }}
            />
          )}
        </>
      );
    },
    notice: (
      <div
        ref={message}
        tabIndex={-1}
        aria-live="polite"
        className={done ? "bg-raise rounded-box mx-2 p-3 text-sm" : "sr-only"}
      >
        {done &&
          ("message" in done ? (
            <p className="text-negative wrap-anywhere">{done.message}</p>
          ) : (
            <p className="wrap-anywhere">
              „{done.hit.title}“{done.place && ` in „${done.place.name}“`}{" "}
              wiederhergestellt.{" "}
              {done.hit.deletion!.deletedWith &&
                "Was darüber lag, ist noch im Papierkorb. "}
              <Link href={done.href} prefetch={false} className={LINK}>
                Öffnen
              </Link>
              {done.notes?.map((note) => (
                <span key={note} className="block">
                  {note}
                </span>
              ))}
            </p>
          ))}
      </div>
    ),
    sheet: chosen && (
      <RestoreSheet
        {...chosen}
        actions={actions}
        onClose={() => setChosen(undefined)}
        onConfirm={(confirmed) =>
          send(
            // With the version of a refusal before.
            items.find(({ id }) => id === chosen.hit.id) ?? chosen.hit,
            chosen.target,
            confirmed,
          )
        }
      />
    ),
  };
}
