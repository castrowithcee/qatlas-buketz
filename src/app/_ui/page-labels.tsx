"use client";

import Link from "next/link";
import type { PagePlace, PageView } from "@/lib/pages";
import { SEARCH_PATH } from "@/lib/auth/routes";
import { namedChoices } from "./named-choices";
import { ChosenChips, ChosenProperty } from "./page-choice";
import { savePageLabelsAction } from "./page-label-actions";
import { PropertyLine, type PropertyState } from "./page-property";
import { reloadPlace } from "./page-tree-store";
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
      {namedChoices(page.labels).map(({ id, name, color }) => (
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

function EditedLabels({
  accountId,
  place,
  pageId,
  version,
  labels,
  offered,
  ...state
}: LabelsOfPage & PropertyState) {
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
  // Inactive ones can only be taken away.
  const choices = namedChoices([
    ...offered.map((label) => ({ ...label, active: true })),
    ...labels.filter(({ active }) => !active),
  ]);
  if (!state.isOpen && !save.unsent && save.value.length === 0) return null;

  return (
    <ChosenProperty
      {...LABELS}
      {...state}
      save={save}
      show={(ids) => <ChosenChips choices={choices} ids={ids} none="Keine" />}
      options={valueOptions(choices)}
      multiple
    />
  );
}
