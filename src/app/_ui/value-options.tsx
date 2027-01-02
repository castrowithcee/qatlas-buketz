import type { StatusCategory } from "@/lib/catalogs";
import type { Color } from "@/lib/catalogs/rules";
import { Avatar } from "./actor";
import { Chip, type ChipTone } from "./chip";
import type { Option } from "./option";
import { OptionSign } from "./option-sign";
import { Status, statusMark, type StatusMark } from "./status";

/** A value that can be chosen, with what decides on its look. */
export type ValueChoice = {
  id: string;
  name: string;
  /** All ids that it means, where it stands for more than itself. */
  ids?: string[];
  active?: boolean;
  /** The heading it stands under in a menu, in place of the name of its filter. */
  group?: string;
  /** Of a status, as the list it is in. */
  category?: string | null;
  listId?: string;
  /** Of a status whose list is not among the choices as a whole. */
  mark?: StatusMark;
  /** Of a status or an option of a field. */
  color?: string | null;
  /** Of a priority. */
  tone?: ChipTone;
};

/** An option of a field also names its symbol, under one of the two names. */
type Offered = ValueChoice & { icon?: string | null; symbol?: string | null };

/** The choices as entries of a `Select` that look like the value they set. `all`: with those that are not offered. */
export const valueOptions = (
  offered: readonly Offered[],
  all = offered,
): Option[] =>
  offered.map((choice) => ({
    id: choice.id,
    name: choice.name,
    look: lookOf(choice, all),
  }));

function lookOf(choice: Offered, all: readonly ValueChoice[]) {
  const { id, name, color, tone } = choice;
  const category = choice.category as StatusCategory | undefined;
  if (category) {
    const mark = choice.mark ?? statusMark(all, id, category);
    return (
      <Status
        name={name}
        category={category}
        mark={mark}
        color={(color as Color | null) ?? undefined}
      />
    );
  }
  if (tone) return <Chip tone={tone}>{name}</Chip>;
  return (
    color && (
      <ColorChip color={color} icon={choice.icon ?? choice.symbol}>
        {name}
      </ColorChip>
    )
  );
}

export const personOptions = (
  people: readonly { id: string; name: string }[],
): Option[] =>
  people.map(({ id, name }) => ({
    id,
    name,
    sign: <Avatar name={name} id={id} />,
  }));

/** An option of a field or a label as its value. */
export function ColorChip({
  color,
  icon,
  children,
}: {
  color: string;
  icon?: string | null;
  children: string;
}) {
  return (
    <Chip>
      <span className={`mr-1 flex ${icon ? "" : "scale-75"}`}>
        <OptionSign color={color} icon={icon} />
      </span>
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </Chip>
  );
}
