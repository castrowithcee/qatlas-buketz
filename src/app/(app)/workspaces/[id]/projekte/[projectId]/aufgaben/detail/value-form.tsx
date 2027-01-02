"use client";

import { useRouter } from "next/navigation";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { flushSync } from "react-dom";
import { FieldDescription } from "@/app/_ui/field-description";
import { NoScriptSubmit } from "@/app/_ui/form";
import { Avatar } from "@/app/_ui/actor";
import { Icon } from "@/app/_ui/icons";
import type { Option } from "@/app/_ui/option";
import { OptionPopover } from "@/app/_ui/option-popover";
import { PeoplePopover } from "@/app/_ui/people-popover";
import { propertyButton, propertyName, propertyRow } from "@/app/_ui/property";
import { ControlInput } from "../control-input";
import { useFillSheet } from "../fill-sheet";
import { labelOf, type Control } from "../values";
import type { EditedTask } from "./edited-task";
import { isChoice, useInPlace } from "./use-in-place";
import { ChoiceText, ValueText, type StatusEntry } from "./value-text";

/** Its frame lies around the text, which stands where the value was. */
const TEXT_LOOK = {
  className:
    "quiet-text text-fg -my-1 -ml-2 min-h-0 w-[calc(100%+0.5rem)] min-w-0 px-[0.4375rem] py-[0.1875rem] text-sm leading-[1.375rem]",
  placeholder: "Tippe, um Text zu ergänzen.",
};

/**
 * One value of a task as a line that opens: a list for a choice, an input for everything else. The
 * native inputs are always there, because without JavaScript nothing could open them.
 */
export function ValueForm({
  task,
  control,
  statuses,
  collapsed,
  late,
  manage,
}: {
  task: EditedTask;
  control: Control;
  statuses: StatusEntry[];
  /** Hidden, but still there without JavaScript, which could not add it. */
  collapsed: boolean;
  late?: string;
  /** For who may change the values of this choice field. */
  manage?: ManageValues;
}) {
  const router = useRouter();
  const fill = useFillSheet();
  const place = useInPlace(task, control, fill.open);
  const { trigger, editing } = place;
  const input = useRef<HTMLDivElement>(null);
  const listId = useId();
  /** A press on the line of an open list closes it before the click comes, which must not open it again. */
  const wasOpen = useRef(false);
  const choice = isChoice(control);
  const isText = control.kind === "text";
  const name = labelOf(control);
  /** A value that was just added, chosen once the server has sent it with the others. */
  const [added, setAdded] = useState<string>();
  const chooseAdded = useEffectEvent((id: string) => {
    setAdded(undefined);
    place.choose({
      [control.name]: chosenAfter(control, place.value[control.name] ?? [], id),
    });
  });
  const hasArrived = control.choices?.some(({ id }) => id === added);
  useEffect(() => {
    if (added && hasArrived) queueMicrotask(() => chooseAdded(added));
  }, [added, hasArrived]);

  function openInput() {
    // At once, because phones open the keyboard only while the tap is handled.
    flushSync(place.open);
    const field = input.current!.querySelector<
      HTMLInputElement | HTMLTextAreaElement
    >("input, textarea")!;
    field.focus();
    if (field instanceof HTMLInputElement) field.select();
    else field.setSelectionRange(field.value.length, field.value.length);
  }

  function closeList() {
    const active = document.activeElement;
    const list = document.getElementById(listId);
    if (!active || active === document.body || list?.contains(active)) {
      trigger.current!.focus();
    }
    place.release();
  }

  return (
    <>
      <form
        {...place.form}
        data-control={control.name}
        className={`min-w-0 flex-col gap-1 ${collapsed ? "hidden noscript:flex" : "flex"}`}
      >
        {place.hidden}
        <div className="flex min-w-0 items-start gap-1">
          <button
            type="button"
            ref={trigger}
            data-tip={`${control.label} ändern`}
            aria-description={`${control.label} ändern`}
            {...(choice
              ? {
                  "aria-haspopup": "listbox",
                  "aria-expanded": place.isOpen,
                  "aria-controls": place.isOpen ? listId : undefined,
                  onPointerDown() {
                    wasOpen.current = place.isOpen;
                  },
                  onClick() {
                    if (wasOpen.current) closeList();
                    else place.open();
                    wasOpen.current = false;
                  },
                }
              : { onClick: openInput })}
            className={`${propertyRow} ${propertyButton} noscript:hidden ${editing ? "hidden" : "grid"}`}
          >
            {/* The space keeps the two apart in the name of the button. */}
            <span className={propertyName}>{name} </span>
            <span
              className={`min-w-0 wrap-anywhere whitespace-pre-wrap ${isText ? "pointer-coarse:text-base pointer-coarse:leading-[1.375rem]" : ""}`}
            >
              <ValueText
                control={control}
                values={place.value}
                statuses={statuses}
                late={late}
              />
            </span>
          </button>
          <div
            ref={input}
            className={`${propertyRow} flex-1 ${editing ? "grid" : "hidden noscript:grid"}`}
          >
            <span
              aria-hidden="true"
              className={`${propertyName} ${isText ? "" : "pt-2 pointer-coarse:pt-3"}`}
            >
              {name}
            </span>
            <ControlInput
              control={control}
              values={place.value}
              hideLabel
              textLook={TEXT_LOOK}
              onChange={place.enter}
            />
          </div>
          {control.description && (
            <FieldDescription name={control.label} text={control.description} />
          )}
          <span className="min-h-target flex min-w-4 shrink-0 items-center">
            {place.mark}
          </span>
        </div>
        {place.bar}
        <NoScriptSubmit />
      </form>
      {choice && place.isOpen && (
        <ChoiceList
          id={listId}
          label={control.label}
          control={control}
          statuses={statuses}
          chosen={place.value[control.name] ?? []}
          anchor={() =>
            trigger.current!.lastElementChild!.getBoundingClientRect()
          }
          onClose={closeList}
          manage={manage}
          onPick={(id) => {
            if (id === NEW_AGENT) return router.push(TOKENS_PATH);
            if (id === EDIT_VALUES) {
              closeList();
              return manage!.edit();
            }
            if (id.startsWith(CREATE_VALUE)) {
              closeList();
              void manage!.create(id.slice(CREATE_VALUE.length)).then(setAdded);
              return;
            }
            place.choose({
              [control.name]: chosenAfter(
                control,
                place.value[control.name] ?? [],
                id,
              ),
            });
          }}
        />
      )}
      {fill.sheet}
    </>
  );
}

const EMPTY: Option = { id: "", name: "Leer" };

export type ManageValues = {
  /** All names of the field, also of inactive values. */
  taken: string[];
  /** The id of the new value, nothing when it was refused. */
  create: (name: string) => Promise<string | undefined>;
  edit: () => void;
};

const CREATE_VALUE = "create:";
const EDIT_VALUES = "edit-values";

function valueEntries({ taken }: ManageValues, query: string): Option[] {
  const name = query.trim();
  const isNew =
    name !== "" &&
    !taken.some((one) => one.toLowerCase() === name.toLowerCase());
  return [
    ...(isNew
      ? [
          {
            id: CREATE_VALUE + name,
            name: `„${name}“ anlegen`,
            sign: <Icon name="plus" />,
          },
        ]
      : []),
    { id: EDIT_VALUES, name: "Werte bearbeiten", sign: <Icon name="edit" /> },
  ];
}

/** The list to choose the value of a control from. */
export function ChoiceList({
  control,
  statuses,
  chosen,
  manage,
  ...list
}: Omit<
  ComponentProps<typeof OptionPopover>,
  "options" | "multiple" | "typed" | "lookup" | "extra"
> & {
  control: Control;
  statuses: StatusEntry[];
  manage?: ManageValues;
}) {
  const { kind, people, choices } = control;
  // A single choice without a value has the entry that stands for none.
  const ids = kind === "choice" && chosen.length === 0 ? [""] : chosen;
  return people ? (
    <PeoplePopover
      {...list}
      people={{ scope: people, known: choices }}
      fixed={[EMPTY]}
      chosen={ids}
    />
  ) : (
    <OptionPopover
      {...list}
      options={choiceOptions(control, statuses, chosen)}
      chosen={ids}
      multiple={kind === "choices"}
      extra={manage && ((query) => valueEntries(manage, query))}
    />
  );
}

/** Not a value of the list of agents: it leads to where one is made. */
export const NEW_AGENT = "new";
export const TOKENS_PATH = "/konto/tokens";

/** The own agents and the offered ones of the workspace, the way to take the entered one out and to a new one. */
function agentOptions(
  agents: NonNullable<Control["agents"]>,
  isEntered: boolean,
): Option[] {
  const entries = (ofWorkspace: boolean) =>
    agents
      .filter(
        ({ selectable, workspace }) =>
          selectable && !!workspace === ofWorkspace,
      )
      .map(({ id, agent, connected }) => ({
        id,
        name: agent,
        sign: <Avatar name="" agent />,
        detail: connected === false ? "Noch nicht verbunden" : undefined,
        group: ofWorkspace ? "In diesem Projekt freigegeben" : "Deine Agents",
      }));
  return [
    ...entries(false),
    ...entries(true),
    ...(isEntered ? [{ id: "", name: "Kein Agent" }] : []),
    { id: NEW_AGENT, name: "Agent anlegen", sign: <Icon name="plus" /> },
  ];
}

/** The choices of a control as the entries of a list, each looking like the value it sets. */
export function choiceOptions(
  control: Control,
  statuses: StatusEntry[],
  /** What is chosen now. */
  chosen: readonly string[] = [],
): Option[] {
  const { choices = [], kind, required, agents } = control;
  if (agents) return agentOptions(agents, chosen.length > 0);
  if (choices.length === 0) {
    return [{ id: "", name: "Nichts zur Auswahl", disabled: true }];
  }
  const options: Option[] = choices.map((choice) => ({
    id: choice.id,
    name: choice.name,
    look: <ChoiceText control={control} choice={choice} statuses={statuses} />,
  }));
  return kind === "choices" || required ? options : [EMPTY, ...options];
}

/** What is chosen once the item was, in the order of the choices. */
export function chosenAfter(
  { choices = [], kind }: Control,
  chosen: string[],
  id: string,
): string[] {
  if (kind === "choice") return id === "" ? [] : [id];
  return choices
    .map((choice) => choice.id)
    .filter((one) => (one === id) !== chosen.includes(one));
}
