import { Chip } from "@/app/_ui/chip";
import { OptionSign } from "@/app/_ui/option-sign";
import { Icon } from "@/app/_ui/icons";
import type { BaseEntry, BasePerson } from "@/lib/bases";
import { valueTexts } from "./entry-text";
import { FileValue } from "./file-value";
import type { EntryField, ShownAs } from "./types";

/** In a cell of the table, whose rows stay low. */
const LIMIT = { chips: 4, text: 200 };

/** Set apart from the number 0 and from "Nein". */
export function Empty() {
  return (
    <>
      <span aria-hidden="true">–</span>
      <span className="sr-only">Ohne Wert</span>
    </>
  );
}

const shorten = (text: string, short: boolean) =>
  short && text.length > LIMIT.text ? `${text.slice(0, LIMIT.text)}…` : text;

export function Chips({
  names,
  colors,
  more = 0,
  hidden = 0,
  unavailable = 0,
  short,
}: {
  names: string[];
  colors?: (ShownAs["options"][number] | undefined)[];
  /** How many there are beyond the names. */
  more?: number;
  /** How many more the account may not see. */
  hidden?: number;
  /** How many more are in the trash. */
  unavailable?: number;
  short: boolean;
}) {
  // Two lines fit, the second one is for the number of the others.
  const most = names.length + more > LIMIT.chips ? 2 : LIMIT.chips;
  const shown = short ? names.slice(0, most) : names;
  const rest = names.length - shown.length + more;
  if (shown.length === 0 && hidden === 0 && unavailable === 0) return <Empty />;
  return (
    <span
      className={`flex flex-wrap items-center gap-1 ${short ? "max-h-[calc(var(--line)-1px)] overflow-hidden" : ""}`}
    >
      {shown.map((name, index) => {
        const option = colors?.[index];
        return (
          <Chip key={index}>
            {option && (
              <span className={`mr-1 flex ${option.icon ? "" : "scale-75"}`}>
                <OptionSign color={option.color} icon={option.icon} />
              </span>
            )}
            <span
              className={`min-w-0 ${short ? "wrap-break-word" : "wrap-anywhere"}`}
            >
              {shorten(name, short)}
            </span>
          </Chip>
        );
      })}
      {rest > 0 && <span className="text-xs">{`und ${rest} weitere`}</span>}
      {hidden > 0 && <Chip>Keine Berechtigung</Chip>}
      {unavailable > 0 && <Chip>Nicht verfügbar</Chip>}
    </span>
  );
}

/** Where a value leads that can be opened, for the types that have such a place. */
export function addressOf(type: EntryField["type"], value: unknown) {
  if (typeof value !== "string") return undefined;
  if (type === "email") {
    return `mailto:${encodeURIComponent(value).replace("%40", "@")}`;
  }
  return type === "url" && /^https?:\/\//i.test(value) ? value : undefined;
}

function One({
  as,
  value,
  people,
  short,
}: {
  as: ShownAs;
  value: unknown;
  people: BasePerson[];
  short: boolean;
}) {
  const names = valueTexts(as, value, people);
  if (names.length === 0) return <Empty />;
  if (as.type === "single_select" || as.type === "multi_select") {
    const ids = [value].flat();
    return (
      <Chips
        names={names}
        colors={ids.map((id) => as.options.find((option) => option.id === id))}
        short={short}
      />
    );
  }
  const href = addressOf(as.type, value);
  const text = shorten(names.join(", "), short);
  if (!href) return text;
  return (
    <a
      href={href}
      {...(as.type === "url" && {
        target: "_blank",
        rel: "noopener noreferrer",
      })}
      className="underline"
    >
      {text}
    </a>
  );
}

/** The value of a field as it reads. What it links to that the account may not see has no name. */
export function EntryValue({
  field,
  entry: { links, files, lookups, formulas, values },
  value = values[field.id],
  people,
  short = false,
}: {
  field: EntryField;
  entry: Pick<BaseEntry, "links" | "files" | "lookups" | "formulas" | "values">;
  /** In place of what the entry holds. */
  value?: unknown;
  people: BasePerson[];
  short?: boolean;
}) {
  if (field.lacks) return <Chip>Nicht verfügbar</Chip>;
  if (field.type === "link") {
    const { targets = [], hidden = 0 } = links?.[field.id] ?? {};
    const all = [values[field.id] ?? []].flat().length;
    return (
      <Chips
        names={targets.map(({ name }) => name ?? "Ohne Namen")}
        more={all - targets.length}
        hidden={hidden}
        short={short}
      />
    );
  }
  // No value, ButtonCell shows the button itself.
  if (field.type === "button") return null;
  if (field.type === "file") {
    return <FileValue held={files?.[field.id]} short={short} />;
  }
  if (field.type !== "lookup" && field.type !== "formula") {
    return <One as={field} value={value} people={people} short={short} />;
  }
  const problem = formulas?.[field.id];
  if (
    problem?.status === "unavailable" ||
    (field.type === "formula" && !field.reads)
  ) {
    return <Chip>Nicht verfügbar</Chip>;
  }
  if (!field.reads) return <Chip>Keine Berechtigung</Chip>;
  if (problem?.status === "error") {
    const text = `Fehler: ${problem.message}`;
    return (
      <span
        data-tip={text}
        className={`text-negative flex items-start gap-1 ${short ? "text-xs leading-4 whitespace-normal" : ""}`}
      >
        <Icon name="warning" className="size-3.5 shrink-0" />
        <span className={short ? "line-clamp-2" : "wrap-anywhere"}>{text}</span>
      </span>
    );
  }
  if (problem) {
    return <span className="text-muted">Noch nicht berechnet</span>;
  }
  const { hidden = 0, more = 0 } = lookups?.[field.id] ?? {};
  if (Array.isArray(value)) {
    return (
      <Chips
        names={valueTexts(field.reads, value, people)}
        more={more}
        hidden={hidden}
        short={short}
      />
    );
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {(hidden === 0 || (value ?? null) !== null) && (
        <One as={field.reads} value={value} people={people} short={short} />
      )}
      {hidden > 0 && <Chip>Keine Berechtigung</Chip>}
    </span>
  );
}
