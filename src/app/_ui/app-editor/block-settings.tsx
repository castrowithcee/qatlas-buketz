import { useRef, useState } from "react";
import type { AppEditorOptions } from "@/lib/apps";
import {
  COLUMNS,
  MAX_BLOCK_ROWS,
  MAX_ROWS,
  type AppBlock,
  type AppPage,
  type Rect,
} from "@/lib/apps/format";
import { Button } from "../button";
import { Field } from "../form";
import { blockName, kindOf, type BlockSettingsProps } from "./kinds";

/** What is set of the chosen block: that of its kind, its place and size, and the way to remove it. */
export function BlockSettings({
  block,
  page,
  options,
  isReadOnly,
  onChange,
  onPlace,
  onRemove,
}: {
  block: AppBlock;
  page: AppPage;
  options: AppEditorOptions;
  isReadOnly: boolean;
  onChange: BlockSettingsProps["onChange"];
  onPlace: (blockId: string, place: Rect, gesture: string) => void;
  onRemove: (blockId: string) => void;
}) {
  const kind = kindOf(block, options);
  const name = kind?.nameOf(block, options);
  const { id, x, y, w, h } = block;
  const place = { x, y, w, h };
  const tallest = Math.min(MAX_BLOCK_ROWS, MAX_ROWS - y);
  /** The last one is where counting begins as it is read out. */
  const inputs: [string, keyof Rect, number, 0 | 1][] = [
    ["Breite", "w", COLUMNS - x, 0],
    ["Höhe", "h", tallest, 0],
    ["Spalte", "x", COLUMNS - w, 1],
    ["Zeile", "y", MAX_ROWS - h, 1],
  ];
  return (
    <>
      <div>
        <h2 className="text-[0.8125rem] font-semibold">
          {kind?.label ?? blockName(block, options)}
        </h2>
        {name && <p className="text-muted text-sm wrap-anywhere">{name}</p>}
      </div>
      {kind?.Settings && !isReadOnly && (
        <kind.Settings {...{ block, page, options, onChange }} />
      )}
      <fieldset disabled={isReadOnly} className="grid grid-cols-2 gap-3">
        <legend className="sr-only">Größe und Lage</legend>
        {inputs.map(([label, key, most, from]) => (
          <NumberInput
            key={`${id} ${key}`}
            label={label}
            value={place[key] + from}
            min={1}
            max={most + from}
            onChange={(value, visit) =>
              onPlace(
                id,
                { ...place, [key]: value - from },
                `${key}:${id}:${visit}`,
              )
            }
          />
        ))}
      </fieldset>
      <p className="text-muted text-xs">
        {`Die Seite hat ${COLUMNS} Spalten. Auf dem Handy stehen die Bausteine untereinander.`}
      </p>
      {!isReadOnly && (
        <Button
          look="danger"
          icon="trash"
          onClick={() => onRemove(id)}
          className="self-start"
        >
          Baustein entfernen
        </Button>
      )}
    </>
  );
}

let visits = 0;

/** Takes every number that fits at once. Anything else stays as it was entered until the input is left. */
function NumberInput({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** visit: the same for everything that is entered until the input is left. */
  onChange: (value: number, visit: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const visit = useRef(0);
  return (
    <Field
      {...{ label, min, max }}
      type="number"
      inputMode="numeric"
      value={text ?? value}
      onFocus={() => {
        visit.current = ++visits;
      }}
      onChange={({ target }) => {
        setText(target.value);
        const entered = target.valueAsNumber;
        if (Number.isInteger(entered) && entered >= min && entered <= max) {
          onChange(entered, visit.current);
        }
      }}
      onBlur={() => setText(null)}
    />
  );
}
