import type { BaseEntry } from "@/lib/bases";
import { isDescription } from "@/lib/tasks/rules";
import {
  checkFieldValue,
  hasOptions,
  isComputed,
  MAX_ENTRY_FILES,
} from "@/lib/fields/value";
import { descriptionHere } from "./descriptions";
import type { ResolvedFile } from "./files";
import {
  isEmpty,
  valuesOf,
  type SourceEntry,
  type SourceField,
  type SourceValue,
} from "./format";
import type { BaseStructure } from "./format";
import type { BasePlan, FieldPlan, TablePlan } from "./mapping";
import {
  MAX_ENTRY_EXCEPTIONS,
  type BaseException,
  type BasePreviewOutcome,
} from "./rules";

/**
 * What an entry of the source is in the base and how it differs from the entry that is there. What
 * the source does not mention is never a difference. Without database access.
 */

/** An option, entry or file that only comes with the import, by its id in the source. */
export type Coming = { originId: string };
export type MappedId = string | Coming;
/** As the API carries it, with what is still to come in the place of an id. */
export type MappedValue =
  string | number | boolean | Coming | MappedId[] | null;

export type Exception = {
  /** Id of the field in the source, null for the whole entry, its description or the files attached to it. */
  field: string | null;
  reason: BaseException;
  message: string | null;
  /** What of the value it is about, as the source calls it, shortened. */
  value: string | number | boolean | null;
};
export type Difference = {
  /** Id of the field in the source, null for the description and the files attached to the entry. */
  field: string | null;
  /** In the base, null for a field that comes with the import. */
  fieldId: string | null;
  oldValue: unknown;
  /** A file that is there with another content stands as Coming. Attached files are a list. */
  newValue: MappedValue;
};

/** What the entries of one import are read with. */
export type ValueContext = {
  plan: Pick<BasePlan, "persons">;
  personNames: ReadonlyMap<string, string>;
  files: ReadonlyMap<string, { name: string; address?: string | null }>;
};
export const valueContext = (
  plan: Pick<BasePlan, "persons">,
  { persons, files }: Pick<BaseStructure, "persons" | "files">,
): ValueContext => ({
  plan,
  personNames: new Map(persons.map(({ id, name }) => [id, name])),
  files: new Map(files.map((file) => [file.id, file])),
});

const SHOWN_MAX_LENGTH = 200;
const shorten = (value: string | number | boolean) =>
  typeof value === "string"
    ? value.slice(0, SHOWN_MAX_LENGTH).toWellFormed()
    : value;

type Item = Extract<SourceValue, unknown[]>[number];
const itemsOf = (raw: SourceValue): Item[] =>
  raw === null ? [] : Array.isArray(raw) ? raw : [raw];
const nameOf = (item: Item) =>
  typeof item === "object" ? (item.name ?? "Ohne Namen") : item;

/** The value of any field as text, as somebody reads it in the source. */
export function textOf(
  { source, options }: Pick<FieldPlan, "source" | "options">,
  raw: SourceValue,
  { personNames, files }: Pick<ValueContext, "personNames" | "files">,
): string {
  const optionName = (id: string) =>
    options.get(id)?.source.name ??
    source.options?.find((option) => option.id === id)?.name;
  const isPerson = ["person", "created_by", "updated_by"].includes(source.type);
  return itemsOf(raw)
    .map((item) => {
      const value = nameOf(item);
      if (typeof value === "boolean") return value ? "Ja" : "Nein";
      if (typeof value === "number") return String(value).replace(".", ",");
      if (source.type === "file") {
        const file = files.get(value);
        if (!file) return value;
        return file.address ? `${file.name} (${file.address})` : file.name;
      }
      if (isPerson) return personNames.get(value) ?? value;
      return optionName(value) ?? value;
    })
    .join(source.type === "file" ? "\n" : ", ");
}

type Mapped = { value: MappedValue; exceptions: Exception[] };

/** The value in the type that the field has or gets. undefined: nothing of it can come. */
export function mapValue(
  field: FieldPlan,
  raw: SourceValue,
  context: ValueContext,
): Omit<Mapped, "value"> & { value: MappedValue | undefined } {
  const { source, type } = field;
  const exceptions: Exception[] = [];
  const lose = (
    reason: BaseException,
    item: Item | null = null,
    message: string | null = null,
  ) => {
    const value = item === null ? null : shorten(nameOf(item));
    exceptions.push({ field: source.id, reason, message, value });
  };
  const all = (value: MappedValue | undefined) => ({ value, exceptions });
  // A button holds no value.
  if (source.type === "button") return all(undefined);
  if (isEmpty(raw)) return all(null);
  const items = itemsOf(raw);

  if (hasOptions(type) || type === "person") {
    const found: MappedId[] = [];
    for (const item of new Set(items)) {
      const id = typeof item === "string" ? item : null;
      if (type === "person") {
        const account = id === null ? undefined : context.plan.persons.get(id);
        if (account) found.push(account);
        else if (id !== null && context.personNames.has(id)) {
          exceptions.push({
            field: source.id,
            reason: "not_mapped",
            message: null,
            value: shorten(context.personNames.get(id)!),
          });
        } else lose("unknown_person", item);
        continue;
      }
      const option = id === null ? undefined : field.options.get(id);
      if (!option) lose("unknown_option", item);
      else if (option.entry.action === "skip") {
        lose("not_mapped", option.source.name);
      } else {
        const target = option.entry.target;
        const to: MappedId = target ?? { originId: option.source.id };
        if (!found.some((one) => keyOfId(one) === keyOfId(to))) found.push(to);
      }
    }
    if (type === "multi_select") {
      return all(found.length > 0 ? found : undefined);
    }
    if (items.length > 1) {
      lose("invalid_value", null, "The field takes one value.");
      return all(undefined);
    }
    return all(found[0]);
  }

  let value: unknown = raw;
  if (type === "text" || type === "long_text") {
    // Already text stays as it is, with its spaces.
    value =
      typeof raw === "string" &&
      ["text", "long_text", "url", "email"].includes(source.type)
        ? raw
        : textOf(field, raw, context);
    if (source.type === "file") {
      for (const item of items) {
        if (typeof item !== "string" || !context.files.has(item)) {
          lose("unknown_file", item);
        }
      }
    }
  } else if (items.length === 1) {
    value = nameOf(items[0]!);
    // As it is written, without moving it to another time zone.
    if (
      type === "date" &&
      (source.type === "created_at" || source.type === "updated_at")
    ) {
      value = String(value).slice(0, 10);
    }
  }
  const checked = checkFieldValue(type, value, NO_REFERENCES);
  if (checked.ok) return all(checked.value as MappedValue);
  lose("invalid_value", items.length === 1 ? items[0]! : null, checked.message);
  return all(undefined);
}
const NO_REFERENCES = {
  optionIds: new Set<string>(),
  accountIds: new Set<string>(),
};

/** An entry at the other end of a link. */
export type LinkedEntry = {
  originId: string;
  /** In the base, null when it only comes with the import. */
  entryId: string | null;
  /** missing: neither in the file nor imported before. taken: others name it and it takes one. */
  state: "ok" | "missing" | "taken";
};

export type CurrentEntry = Pick<BaseEntry, "id" | "values" | "version"> & {
  description: string;
  /** Ids of the files attached to it that the actor sees. */
  attachments?: string[];
};
export type ComparedEntry = {
  entryId: string | null;
  outcome: BasePreviewOutcome;
  /** For one that is there what would change, nothing for a new one. */
  changes: Difference[];
  exceptions: Exception[];
  /** Everything that the source says, by the id of the field in the source. */
  values: Map<string, MappedValue>;
  /** Not set when the source says nothing. */
  description?: string;
  /** Likewise, the files attached to the entry. */
  attachments?: MappedId[];
};

const keyOfId = (id: unknown) =>
  typeof id === "object" && id !== null
    ? `new:${(id as Coming).originId}`
    : String(id);
/** Lists are sets: options have no order, and that of links counts at each end on its own. */
const same = (a: unknown, b: unknown) => {
  if (!Array.isArray(a) || !Array.isArray(b)) {
    return typeof a === typeof b && keyOfId(a) === keyOfId(b);
  }
  const known = new Set(b.map(keyOfId));
  return a.length === b.length && a.every((one) => known.has(keyOfId(one)));
};

/** By the id of a field, which can be the name of anything. */
const countOf = (counts: Record<string, number> | undefined, id: string) =>
  counts && Object.hasOwn(counts, id) ? counts[id]! : 0;

/** Those that lose something stay first, so that the ones left out never hide that something is lost. */
function capExceptions(all: Exception[]): Exception[] {
  if (all.length <= MAX_ENTRY_EXCEPTIONS) return all;
  const isHarmless = ({ reason }: Exception) =>
    reason === "hidden" || reason === "outside_link";
  return [...all.filter((one) => !isHarmless(one)), ...all.filter(isHarmless)]
    .slice(0, MAX_ENTRY_EXCEPTIONS)
    .concat({
      field: null,
      reason: "more_exceptions",
      message: null,
      value: all.length - MAX_ENTRY_EXCEPTIONS,
    });
}

/** Including those that are only counted. */
export const countExceptions = (exceptions: readonly Exception[]) =>
  exceptions.reduce(
    (sum, { reason, value }) =>
      sum + (reason === "more_exceptions" ? Number(value) : 1),
    0,
  );

export function compareEntry(
  { source, target, fields }: TablePlan,
  data: SourceEntry,
  current: CurrentEntry | null,
  /** By the id of the link field, only for those that the entry names. */
  links: ReadonlyMap<string, LinkedEntry[]>,
  /** With the public address of this instance. */
  context: ValueContext & { instance: URL },
  /** The files that the entry names, by their id in the source. */
  files: ReadonlyMap<string, ResolvedFile> = new Map(),
): ComparedEntry {
  const exceptions: Exception[] = [];
  const values = new Map<string, MappedValue>();
  const changes: Difference[] = [];
  const named = valuesOf(data);
  for (const { id } of source.fields) {
    const field = fields.get(id)!;
    const { entry, type } = field;
    if (entry.action === "skip") continue;
    const hidden = countOf(data.hidden, id);
    if (hidden > 0) {
      exceptions.push({
        field: id,
        reason: "hidden",
        message: null,
        value: hidden,
      });
    }
    const raw = named.has(id)
      ? named.get(id)
      : computedValue(field.source, data);
    if (raw === undefined || isComputed(type)) continue;
    if (type === "file") {
      const old = current?.values[field.target?.id ?? ""];
      const { value, change } = mapFiles(
        id,
        {
          files: isEmpty(raw) ? [] : itemsOf(raw),
          hidden,
          unavailable: countOf(data.unavailable, id),
        },
        (old as string[] | undefined) ?? [],
        files,
        exceptions,
      );
      if (!value) continue;
      values.set(id, value);
      if (current && change) {
        const fieldId = field.target?.id ?? null;
        changes.push({ field: id, fieldId, ...change });
      }
      continue;
    }
    let value: MappedValue | undefined;
    if (type === "link") {
      value = mapLinks(field, links.get(id) ?? [], exceptions);
    } else {
      const mapped = mapValue(field, raw, context);
      exceptions.push(...mapped.exceptions);
      if (field.entry.notices.includes("outside_link") && !isEmpty(raw)) {
        exceptions.push({
          field: id,
          reason: "outside_link",
          message: null,
          value: itemsOf(raw).length,
        });
      }
      value = mapped.value;
    }
    if (value === undefined) continue;
    const old = (field.target && current?.values[field.target.id]) ?? null;
    if (
      hasOptions(type) &&
      !keepsActive(field, value, old, (name) =>
        exceptions.push({
          field: id,
          reason: "inactive_option",
          message: null,
          value: shorten(name),
        }),
      )
    ) {
      continue;
    }
    // One that comes with the import takes what is missing, and becomes required after that.
    if (value === null && old !== null && field.target?.required) {
      exceptions.push({
        field: id,
        reason: "required",
        message: null,
        value: null,
      });
      continue;
    }
    values.set(id, value);
    const isSame =
      Array.isArray(value) || Array.isArray(old)
        ? same(value ?? [], old ?? [])
        : same(value, old);
    if (current && !isSame) {
      changes.push({
        field: id,
        fieldId: field.target?.id ?? null,
        oldValue: old,
        newValue: value,
      });
    }
  }
  let description: string | undefined;
  if (data.description !== undefined) {
    const text = descriptionHere(data.description, files, context.instance);
    if (!isDescription(text)) {
      exceptions.push({
        field: null,
        reason: "invalid_value",
        message: "The description is too long.",
        value: null,
      });
    } else {
      description = text;
      if (current && text !== current.description) {
        changes.push({
          field: null,
          fieldId: null,
          oldValue: current.description,
          newValue: text,
        });
      }
    }
  }
  let attachments: MappedId[] | undefined;
  if (data.attachments) {
    const { hidden } = data.attachments;
    if (hidden > 0) {
      const reason = "hidden" as const;
      exceptions.push({ field: null, reason, message: null, value: hidden });
    }
    const { value, change } = mapFiles(
      null,
      data.attachments,
      current?.attachments ?? [],
      files,
      exceptions,
    );
    attachments = value;
    if (current && change) {
      changes.push({ field: null, fieldId: null, ...change });
    }
  }
  const rest = {
    entryId: current?.id ?? null,
    changes,
    exceptions,
    values,
    description,
    attachments,
  };
  if (current) {
    return {
      ...rest,
      exceptions: capExceptions(exceptions),
      outcome: changes.length > 0 ? "different" : "same",
    };
  }
  const given = new Set(
    [...values].flatMap(([id, value]) =>
      value === null ? [] : (fields.get(id)!.target?.id ?? []),
    ),
  );
  const lacking = (target?.fields ?? []).filter(
    ({ id, required }) => required && !given.has(id),
  );
  for (const { id, name } of lacking) {
    const field = [...fields.values()].find((one) => one.target?.id === id);
    exceptions.push({
      field: field?.source.id ?? null,
      reason: "required",
      message: null,
      value: shorten(name),
    });
  }
  return {
    ...rest,
    exceptions: capExceptions(exceptions),
    outcome: lacking.length > 0 ? "invalid" : "new",
  };
}

/** What the entry tells about itself where the source has a field for it but no value. */
export function computedValue(
  source: SourceField,
  data: SourceEntry,
): SourceValue | undefined {
  switch (source.type) {
    case "created_at":
      return data.createdAt;
    case "updated_at":
      return data.updatedAt;
    case "created_by":
      return data.createdBy;
    case "updated_by":
      return data.updatedBy;
  }
}

function mapLinks(
  { source, target }: FieldPlan,
  linked: LinkedEntry[],
  exceptions: Exception[],
): MappedValue | undefined {
  const lose = (reason: BaseException, value: string | number) =>
    exceptions.push({
      field: source.id,
      reason,
      message: null,
      value: shorten(value),
    });
  const found: MappedId[] = [];
  for (const { originId, entryId, state } of linked) {
    if (state === "ok") found.push(entryId ?? { originId });
    else lose(state === "missing" ? "missing_link" : "link_taken", originId);
  }
  const multiple = target?.link?.multiple ?? source.link!.multiple;
  if (!multiple && found.length > 1) {
    lose("too_many_links", found.length);
    return undefined;
  }
  // Nothing of what the source names is there, which is not the same as no link.
  return found.length === 0 && linked.length > 0 ? undefined : found;
}

/**
 * The files of one list. What of them cannot come is told and never takes away one that is there: as long as
 * the source does not name all it has, the others stay behind them.
 */
function mapFiles(
  field: string | null,
  source: { files: Item[]; hidden: number; unavailable: number },
  old: string[],
  files: ReadonlyMap<string, ResolvedFile>,
  exceptions: Exception[],
): {
  /** Undefined when nothing can be said about it. */
  value?: MappedId[];
  change?: Pick<Difference, "oldValue" | "newValue">;
} {
  const lose = (reason: BaseException, value: string | number) =>
    exceptions.push({ field, reason, message: null, value: shorten(value) });
  const found: MappedId[] = [];
  /** Those that are there with another content. */
  const outdated = new Map<MappedId, Coming>();
  let isWhole = source.hidden + source.unavailable === 0;
  for (const item of new Set(source.files)) {
    const originId = String(typeof item === "object" ? item.id : item);
    const file = files.get(originId);
    if (!file) {
      lose("unknown_file", nameOf(item) as string);
      isWhole = false;
      continue;
    }
    const { state, name, fileId } = file;
    if (state !== "new" && state !== "same" && state !== "different") {
      lose(state, name);
    }
    if (fileId) found.push(fileId);
    else if (state === "new") found.push({ originId });
    else isWhole = false;
    if (fileId && state === "different") outdated.set(fileId, { originId });
  }
  if (!isWhole) found.push(...old.filter((id) => !found.includes(id)));
  if (found.length > MAX_ENTRY_FILES) {
    lose("too_many_files", found.length);
    return {};
  }
  // Nothing of what the source names is there, which is not the same as no file.
  if (!isWhole && found.length === 0) return {};
  return {
    value: found,
    change:
      outdated.size === 0 && same(found, old)
        ? undefined
        : {
            oldValue: old,
            newValue: found.map((id) => outdated.get(id) ?? id),
          },
  };
}

/** An option that is out of use only stays where the entry has it already. */
function keepsActive(
  { options, target }: FieldPlan,
  value: MappedValue,
  old: unknown,
  tell: (name: string) => void,
): boolean {
  const inactive = new Map(
    (target?.options ?? [])
      .filter(({ active }) => !active)
      .map(({ id, name }) => [id, name]),
  );
  if (inactive.size === 0 || options.size === 0) return true;
  const kept = new Set([old].flat());
  const lost = [value]
    .flat()
    .filter(
      (id) => typeof id === "string" && inactive.has(id) && !kept.has(id),
    );
  for (const id of lost) tell(inactive.get(id as string)!);
  return lost.length === 0;
}
