"use client";

import Link from "next/link";
import { Fragment, useId, useRef } from "react";
import type { PagePlace, PageView } from "@/lib/pages";
import { SEARCH_PATH } from "@/lib/auth/routes";
import { Chip } from "./chip";
import { OptionPopover } from "./option-popover";
import { savePageLabelsAction } from "./page-label-actions";
import { PropertyLine, type PropertyState } from "./page-property";
import { reloadPlace } from "./page-tree-store";
import { SaveBar, SaveMark } from "./save-state";
import { LABEL, searchQuery } from "./search/address";
import { useSave } from "./use-save";
import { ColorChip, valueOptions } from "./value-options";

export type LabelsOfPage = {
  accountId: string;
  place: PagePlace;
  pageId: string;
  version: number;
  /** Those it has. */
  labels: PageView["labels"];
  /** The active ones of the workspace. */
  offered: Omit<PageView["labels"][number], "active">[];
};

export const LABELS = { name: "Etiketten", icon: "tag" } as const;

/** The labels of a page, which are those of tasks as well. */
export function PageLabels({
  state,
  ...page
}: LabelsOfPage & {
  /** Without it they are only shown. */
  state?: PropertyState;
}) {
  if (state) return <EditedLabels {...page} {...state} />;
  if (page.labels.length === 0) return null;
  return (
    <PropertyLine {...LABELS}>
      {namedLabels(page.labels).map(({ id, name, color }) => (
        <Link
          key={id}
          href={`${SEARCH_PATH}${searchQuery({ text: "", tab: "seiten", filters: { [LABEL]: [id] }, titleOnly: false })}`}
          prefetch={false}
          data-tip={`Seiten mit „${name}“ suchen`}
          aria-description={`Seiten mit „${name}“ suchen`}
          className="min-h-target rounded-control inline-flex max-w-full items-center max-md:min-h-[44px]"
        >
          <ColorChip color={color}>{name}</ColorChip>
        </Link>
      ))}
    </PropertyLine>
  );
}

/** As tasks name them. */
const namedLabels = (labels: PageView["labels"]) =>
  labels.map((label) => ({
    ...label,
    name: label.active ? label.name : `${label.name} (deaktiviert)`,
  }));

function EditedLabels({
  accountId,
  place,
  pageId,
  version,
  labels,
  offered,
  isOpen,
  onOpen,
  onClose,
}: LabelsOfPage & PropertyState) {
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  /** A press on the button of an open list closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);
  // Sorted, so that the same labels are the same value.
  const save = useSave<string[]>({
    key: `${accountId}:page:${pageId}:labels`,
    value: labels.map(({ id }) => id).sort(),
    version,
    async send(next, base) {
      const answer = await savePageLabelsAction({
        place: { kind: place.kind, id: place.id },
        pageId,
        labels: next,
        base,
      });
      if (answer.status === "saved") reloadPlace(place.id);
      return answer;
    },
  });
  const { value } = save;
  // Inactive ones can only be taken away.
  const choices = namedLabels([
    ...offered.map((label) => ({ ...label, active: true })),
    ...labels.filter(({ active }) => !active),
  ]);
  if (!isOpen && !save.unsent && value.length === 0) return null;

  function closeList() {
    const active = document.activeElement;
    const list = document.getElementById(listId);
    if (!active || active === document.body || list?.contains(active)) {
      trigger.current!.focus();
    }
    onClose();
  }

  const marks = (ids: string[]) => {
    const known = choices.filter(({ id }) => ids.includes(id));
    // Set by somebody else just now, the page brings its name in a moment.
    const unknown = ids.filter((id) => !known.some((one) => one.id === id));
    if (ids.length === 0) return <span className="text-muted">Keine</span>;
    return [
      ...known.map(({ id, name, color }) => ({
        id,
        mark: <ColorChip color={color}>{name}</ColorChip>,
      })),
      ...unknown.map((id) => ({ id, mark: <Chip>Unbekannt</Chip> })),
    ].map(({ id, mark }, at) => (
      <Fragment key={id}>
        {at > 0 && <span className="sr-only">, </span>}
        {mark}
      </Fragment>
    ));
  };
  const side = (ids: string[]) => (
    <span className="flex flex-wrap gap-1">{marks(ids)}</span>
  );

  return (
    <>
      <PropertyLine
        {...LABELS}
        button={{
          ref: trigger,
          "aria-haspopup": "listbox",
          "aria-expanded": isOpen,
          "aria-controls": isOpen ? listId : undefined,
          onPointerDown() {
            wasOpen.current = isOpen;
          },
          onClick() {
            if (wasOpen.current) closeList();
            else onOpen();
            wasOpen.current = false;
          },
        }}
        mark={
          <SaveMark
            compact="always"
            state={save.sending ? "saving" : save.state}
          />
        }
        below={
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save.save();
            }}
          >
            <SaveBar
              save={save}
              trigger={trigger}
              current={save.current && side(save.current)}
              own={save.current && side(value)}
            />
          </form>
        }
      >
        {marks(value)}
      </PropertyLine>
      {isOpen && (
        <OptionPopover
          id={listId}
          label={LABELS.name}
          options={
            choices.length > 0
              ? valueOptions(choices)
              : [{ id: "", name: "Nichts zur Auswahl", disabled: true }]
          }
          chosen={value}
          multiple
          anchor={() => trigger.current!.getBoundingClientRect()}
          onClose={closeList}
          onPick={(id) => {
            const known = choices.map((choice) => choice.id);
            save.edit(
              known
                .filter((one) => (one === id) !== value.includes(one))
                .sort(),
            );
            save.save();
          }}
        />
      )}
    </>
  );
}
