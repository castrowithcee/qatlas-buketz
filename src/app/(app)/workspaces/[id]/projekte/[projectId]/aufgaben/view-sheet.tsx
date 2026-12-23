"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Segmented, Select } from "@/app/_ui/choice";
import { FilterFields } from "@/app/_ui/filter";
import { Sheet } from "@/app/_ui/sheet";
import type { Presentation } from "@/lib/views/rules";
import {
  filterGroups,
  groupChoices,
  sortChoices,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

/**
 * "Anzeige": presentation, grouping, sorting and filters of a view. The choice is collected in the sheet and
 * written into the address at once.
 */
export function ViewButton({
  path,
  source,
  options,
  reset,
}: {
  /** Address of the view without query. */
  path: string;
  source: ViewSource;
  options: ViewOptions;
  /** The default display of the view. */
  reset: ViewOptions;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<ViewOptions | null>(null);
  const count = Object.values(options.filters).flat().length;
  return (
    <>
      <Button icon="filter" onClick={() => setDraft(options)}>
        Anzeige{count > 0 && ` (${count})`}
      </Button>
      {draft && (
        <Sheet
          title="Anzeige"
          onClose={() => setDraft(null)}
          footer={
            <>
              <Button look="quiet" onClick={() => setDraft(reset)}>
                Zurücksetzen
              </Button>
              <Button
                look="primary"
                onClick={() => {
                  setDraft(null);
                  const next = { ...draft, view: options.view };
                  router.push(`${path}${viewQuery(next)}`, { scroll: false });
                }}
              >
                Anwenden
              </Button>
            </>
          }
        >
          <Segmented
            label="Darstellung"
            name="darstellung"
            options={[
              { id: "list", label: "Liste" },
              { id: "board", label: "Kanban" },
              { id: "table", label: "Tabelle" },
            ]}
            value={draft.presentation ?? "list"}
            onChange={(id) =>
              setDraft({ ...draft, presentation: id as Presentation })
            }
          />
          {draft.presentation !== "board" && (
            <Select
              label="Gruppierung"
              options={groupChoices(source)}
              value={draft.group}
              onChange={(event) =>
                setDraft({ ...draft, group: event.target.value })
              }
            />
          )}
          <Select
            label="Sortierung"
            options={sortChoices(source)}
            value={draft.sort}
            onChange={(event) =>
              setDraft({ ...draft, sort: event.target.value })
            }
          />
          <Segmented
            label="Richtung"
            name="richtung"
            options={[
              { id: "auf", label: "Aufsteigend" },
              { id: "ab", label: "Absteigend" },
            ]}
            value={draft.descending ? "ab" : "auf"}
            onChange={(id) => setDraft({ ...draft, descending: id === "ab" })}
          />
          <FilterFields
            groups={filterGroups(source)}
            value={draft.filters}
            onChange={(filters) => setDraft({ ...draft, filters })}
          />
        </Sheet>
      )}
    </>
  );
}
