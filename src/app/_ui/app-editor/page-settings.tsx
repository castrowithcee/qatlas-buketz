import { useState } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import type { AppPage } from "@/lib/apps/format";
import { holdsNoValue } from "@/lib/fields/value";
import { knownSymbol } from "@/lib/symbols/library";
import { Button } from "../button";
import { Select } from "../choice";
import { ConfirmSheet } from "../confirm-sheet";
import { Sheet } from "../sheet";
import { LibraryIcon } from "../symbol";
import { IconPanel } from "../symbol-sheet";
import { Problems, TextInput } from "./inputs";
import { blockName } from "./kinds";
import { OwnSelect } from "./own-select";
import { changeTable, tableLosses, withValue } from "./pages";
import { VisibleTo } from "./visible-to";

type ListPage = Extract<AppPage, { kind: "list" }>;

/** What is set of the page while no block is chosen. */
export function PageSettings({
  page,
  options,
  problems,
  isReadOnly,
  onChange,
  onTable,
  onRemove,
}: {
  page: AppPage;
  options: AppEditorOptions;
  /** Why the server does not take what is set of it. */
  problems: string[];
  isReadOnly: boolean;
  onChange: (change: (page: AppPage) => AppPage, gesture?: string) => void;
  onTable: (change: (page: AppPage) => AppPage) => void;
  onRemove: () => void;
}) {
  const [isChoosingSymbol, setChoosingSymbol] = useState(false);
  const [wanted, setWanted] = useState<string | null>(null);
  const symbol = knownSymbol(page.symbol ?? null);
  const table =
    page.kind === "list"
      ? options.tables.find(({ id }) => id === page.tableId)
      : undefined;
  const changeList = (change: (page: ListPage) => ListPage) =>
    onChange((one) => (one.kind === "list" ? change(one) : one));
  const toTable = (tableId: string) =>
    onTable((one) => changeTable(one, tableId));
  const losses = tableLosses(page);
  const lost = [
    ...losses.blocks.map((block) => blockName(block, options)),
    ...(losses.own ? ["„Nur eigene Einträge“"] : []),
    ...(losses.subtitle ? ["die zweite Zeile der Liste"] : []),
  ];
  return (
    <>
      <h2 className="text-[0.8125rem] font-semibold">Seite</h2>
      <Problems problems={problems} />
      <fieldset
        key={page.id}
        disabled={isReadOnly}
        className="flex min-w-0 flex-col gap-4"
      >
        <TextInput
          data-page-name
          label="Name"
          maxLength={200}
          value={page.name}
          emptyNote="Eine Seite braucht einen Namen. Es bleibt beim bisherigen."
          onChange={(name, visit) =>
            onChange((one) => ({ ...one, name }), `name:${page.id}:${visit}`)
          }
        />
        <Button
          aria-haspopup="dialog"
          className="self-start"
          onClick={() => setChoosingSymbol(true)}
        >
          {symbol && <LibraryIcon name={symbol} />}
          Symbol wählen
        </Button>
        {page.kind === "list" && (
          <>
            <Select
              label="Tabelle"
              options={[
                ...(table
                  ? []
                  : [{ id: page.tableId, name: "Gibt es nicht mehr" }]),
                ...options.tables,
              ]}
              value={page.tableId}
              onChange={({ target }) =>
                lost.length > 0
                  ? setWanted(target.value)
                  : toTable(target.value)
              }
            />
            {table && (
              <>
                <Select
                  label="Zweite Zeile der Liste"
                  empty="Keine"
                  options={table.fields.filter(
                    ({ type }) => !holdsNoValue(type),
                  )}
                  value={page.subtitleFieldId ?? ""}
                  onChange={({ target }) =>
                    changeList((one) =>
                      withValue(
                        one,
                        "subtitleFieldId",
                        target.value || undefined,
                      ),
                    )
                  }
                />
                <OwnSelect
                  label="Welche Einträge"
                  value={page.own}
                  table={table}
                  tables={options.tables}
                  onChange={(own) =>
                    changeList((one) => withValue(one, "own", own))
                  }
                />
              </>
            )}
          </>
        )}
        <VisibleTo
          value={page.visibleTo}
          grants={options.grants}
          onChange={(value) =>
            onChange((one) => withValue(one, "visibleTo", value))
          }
        />
      </fieldset>
      <p className="text-muted text-xs">
        Wer die App nutzt, sieht nur, was hier angeordnet ist. Zugriff auf die
        Base ist dafür nicht nötig.
      </p>
      {!isReadOnly && (
        <Button
          look="danger"
          icon="trash"
          className="self-start"
          onClick={onRemove}
        >
          Seite löschen
        </Button>
      )}
      {isChoosingSymbol && (
        <Sheet
          title="Symbol der Seite"
          onClose={() => setChoosingSymbol(false)}
        >
          <IconPanel
            draft={{ icon: page.symbol ?? null, showsImage: false }}
            isKept={false}
            onChoose={(icon) =>
              onChange((one) => withValue(one, "symbol", icon ?? undefined))
            }
          />
        </Sheet>
      )}
      {wanted !== null && (
        <ConfirmSheet
          title="Tabelle wechseln?"
          confirm="Wechseln"
          onClose={() => setWanted(null)}
          onConfirm={() => {
            setWanted(null);
            toTable(wanted);
          }}
        >
          <p>Das gehört zur bisherigen Tabelle und wird entfernt:</p>
          <ul className="list-disc py-2 pl-5">
            {lost.map((name, at) => (
              <li key={at}>{name}</li>
            ))}
          </ul>
          <p>„Rückgängig“ holt alles in einem Schritt zurück.</p>
        </ConfirmSheet>
      )}
    </>
  );
}
