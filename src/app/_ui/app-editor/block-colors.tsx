import { useId, useRef, useState } from "react";
import { hardToRead, INK, isFreeColor, MARK } from "@/lib/apps/format";
import type { AppBlock } from "@/lib/apps/format";
import { PALETTE, type PaletteColor } from "@/lib/pages/format/types";
import { Button } from "../button";
import { ColorPicker } from "../color-picker";
import { ColorRow } from "../color-row";
import { Icon } from "../icons";
import { PALETTE_LABELS } from "../palette-labels";
import { nextVisit } from "./inputs";
import type { BlockSettingsProps } from "./kinds";
import { withValue } from "./pages";

type Key = "fill" | "textColor" | "color";
/** A button has every color that a block can have. */
type Colored = Extract<AppBlock, { type: "button" }>;

const FIRST_COLOR = "#4a7fe0";

/** What a name of the palette stands for: a surface is a mark, text and a button are an ink. */
const TONES = {
  fill: { label: "Farbe der Fläche", variable: "mark", values: MARK },
  textColor: { label: "Farbe des Textes", variable: "ink", values: INK },
  color: { label: "Farbe des Knopfs", variable: "ink", values: INK },
} as const;

const nameOf = (color: string) =>
  isFreeColor(color) ? color : PALETTE_LABELS[color as PaletteColor];
const cssOf = (key: Key, color: string) =>
  isFreeColor(color) ? color : `var(--${TONES[key].variable}-${color})`;

function Swatches({
  label,
  colors,
  chosen,
  css,
  onChoose,
}: {
  label: string;
  colors: readonly string[];
  chosen: string | undefined;
  css: (color: string) => string;
  onChoose: (color: string) => void;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="grid grid-cols-5 gap-2"
    >
      {colors.map((color) => (
        <label
          key={color}
          data-tip={nameOf(color)}
          className="has-checked:outline-fg border-control relative flex min-h-9 items-center justify-center rounded-lg border forced-color-adjust-none has-checked:outline-2 has-checked:outline-offset-2 pointer-coarse:min-h-11"
          style={{ background: css(color) }}
        >
          <input
            type="radio"
            name={name}
            aria-label={nameOf(color)}
            checked={color === chosen}
            onChange={() => onChoose(color)}
            className="absolute inset-0 size-full min-h-0! min-w-0! cursor-pointer appearance-none rounded-lg"
          />
          {color === chosen && (
            <span className="bg-bg text-fg pointer-events-none flex rounded-full p-0.5">
              <Icon name="check" className="size-3.5" />
            </span>
          )}
        </label>
      ))}
    </div>
  );
}

function ColorChoice({
  colorKey,
  value,
  recent,
  onChange,
}: {
  colorKey: Key;
  value: string | undefined;
  recent: string[];
  onChange: (value: string | undefined, visit: number) => void;
}) {
  const { label, values } = TONES[colorKey];
  /** Everything that is chosen until the box is opened again is one step back. */
  const visit = useRef(0);
  /** As when the box was opened, so that nothing moves under the hand. */
  const [offered, setOffered] = useState<string[]>([]);
  const choose = (color: string | undefined) => onChange(color, visit.current);
  const css = (color: string) => cssOf(colorKey, color);
  return (
    <ColorRow
      label={label}
      note={value && nameOf(value)}
      swatch={value && css(value)}
      height={560}
      onOpen={() => {
        visit.current = nextVisit();
        setOffered(recent);
      }}
    >
      <Swatches
        label="Palette"
        colors={PALETTE}
        chosen={value}
        css={css}
        onChoose={choose}
      />
      {offered.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <p aria-hidden="true" className="text-faint text-xs">
            Zuletzt benutzt
          </p>
          <Swatches
            label="Zuletzt benutzt"
            colors={offered}
            chosen={value}
            css={css}
            onChoose={choose}
          />
        </div>
      )}
      <Button
        look="quiet"
        aria-pressed={value === undefined}
        onClick={() => choose(undefined)}
        className="aria-pressed:bg-active aria-pressed:text-fg self-start"
      >
        Ohne Farbe
      </Button>
      <ColorPicker
        label={label}
        value={
          !value
            ? FIRST_COLOR
            : isFreeColor(value)
              ? value
              : values[value as PaletteColor][0]
        }
        onChange={choose}
      />
    </ColorRow>
  );
}

/** Which of light and dark it is hard to read in, empty when it is not. */
function warningOf({ fill, textColor }: { fill?: string; textColor?: string }) {
  const { light, dark } = hardToRead({ fill, textColor });
  if (!light && !dark) return "";
  const where = light && dark ? "Hell und Dunkel" : light ? "Hell" : "Dunkel";
  return `Der Text ist auf dieser Fläche schwer zu lesen: in ${where}.`;
}

export function BlockColorSettings({
  block,
  recent,
  onChange,
}: {
  block: Exclude<AppBlock, { type: "view" }>;
  recent: string[];
  onChange: BlockSettingsProps["onChange"];
}) {
  const keys: Key[] = ["fill", "textColor"];
  if (block.type === "button") keys.push("color");
  const warning = warningOf(block);
  return (
    <div className="flex flex-col gap-1">
      {keys.map((key) => (
        <ColorChoice
          key={key}
          colorKey={key}
          value={(block as Colored)[key]}
          recent={recent}
          onChange={(value, visit) =>
            onChange(
              (one) => withValue(one as Colored, key, value),
              `color:${block.id}:${key}:${visit}`,
            )
          }
        />
      ))}
      {/* Always there, so that a warning that comes is announced. */}
      <div role="status">
        {warning && (
          <p className="text-notice flex gap-2 text-sm">
            <Icon name="warning" className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">{warning}</span>
          </p>
        )}
      </div>
    </div>
  );
}
