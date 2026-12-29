import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import {
  valueTexts,
  type Texts,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/entry-text";
import {
  INPUT,
  submitOnEnter,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/value-input";
import { Button } from "../button";
import { isUnreadable } from "../carrier";
import { FieldInput } from "../field-input";
import { readFieldValue } from "../field-value";
import { Notice } from "../form";
import { SaveBar, SaveMark } from "../save-state";
import { useSave } from "../use-save";
import { valueReason } from "../value-reason";
import {
  changeValue,
  peopleFor,
  textsIn,
  type ChangedPlace,
} from "./change-value";
import { useAppScene } from "./data";
import { inputName, inputsOf } from "./inputs";
import type { KnownEntry } from "./known";
import { shownEntry } from "./values";

const ONE_CHOICE = ["single_select", "checkbox", "person"];

/**
 * The input of one value with its name and whether it is saved. A choice made with the pointer is saved at once,
 * everything else with Enter and on leaving. Escape drops what was entered.
 */
export function FieldEditor({
  place,
  known: { entry, round },
  fieldId,
}: {
  place: ChangedPlace;
  known: KnownEntry;
  /** One that the app marks as editable there. */
  fieldId: string;
}) {
  const scene = useAppScene();
  const edit = scene.data.edit!;
  const box = useRef<HTMLFormElement>(null);
  const byKey = useRef(false);
  /** Something was entered since it is shown. What was kept from before waits for a decision. */
  const [isTouched, setTouched] = useState(false);
  /** The browser cannot read what is in the input, and tells that it is empty. */
  const [isUnread, setUnread] = useState(false);
  /** It was left like that. */
  const [isLeft, setLeft] = useState(false);
  const save = useSave<Texts>({
    key: inputsOf(edit, place.blockId) + inputName(entry.id, fieldId),
    value: { [fieldId]: textsIn(entry, fieldId, scene) },
    version: round,
    send: (value, base) =>
      changeValue(
        scene,
        place,
        entry.id,
        fieldId,
        value[fieldId] ?? [],
        base[fieldId] ?? [],
      ),
  });
  const [field] = shownEntry(entry, [fieldId], scene.fields).fields;
  const conflict = save.current !== undefined;

  const input = () => box.current?.querySelector<HTMLInputElement>(INPUT);
  const cannotRead = () => isUnreadable(input());

  function leave() {
    if (cannotRead()) setLeft(true);
    else if (save.unsent && !conflict) save.save();
  }
  function discard() {
    // It looks the same as the empty value that takes its place.
    if (cannotRead()) box.current!.reset();
    setLeft(false);
    setUnread(false);
    setTouched(false);
    save.discard();
  }
  // The entry or its sheet can be left without leaving the input, such as with the way back of the phone.
  const end = useEffectEvent(() => {
    // What was refused waits for a decision.
    if (!isTouched || !save.unsent || save.state === "failed") return;
    if (isUnread) save.discard();
    else save.save();
  });
  useEffect(() => () => end(), []);

  if (!field) return null;
  const { type, name } = field;
  const people = peopleFor(scene, place, fieldId);
  const texts = save.value[fieldId] ?? [];
  const told = (values: Texts | undefined) =>
    values &&
    (valueTexts(
      field,
      readFieldValue(type, values[fieldId] ?? []),
      people,
    ).join(", ") ||
      "Leer");

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape") return submitOnEnter(event);
    const isEntered = isLeft || isUnread || save.unsent;
    // Otherwise it closes the sheet around, and two values that stand against each other wait for a decision.
    if (event.nativeEvent.isComposing || !isEntered || conflict) return;
    event.preventDefault();
    event.stopPropagation();
    discard();
  }

  return (
    <form
      ref={box}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        leave();
      }}
      onKeyDown={onKeyDown}
      onKeyDownCapture={() => {
        byKey.current = true;
      }}
      onPointerDownCapture={() => {
        byKey.current = false;
      }}
      onBlur={({ currentTarget, relatedTarget }: FocusEvent<HTMLElement>) => {
        // What was kept from before is only sent when somebody says so.
        const isWithin = currentTarget.contains(relatedTarget);
        if (!isWithin && (isTouched || cannotRead())) leave();
      }}
      className="flex min-w-0 flex-col gap-1"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
        <span
          aria-hidden="true"
          className="text-muted text-[0.8125rem] wrap-anywhere"
        >
          {name}
        </span>
        <SaveMark state={save.sending ? "saving" : save.state} />
      </div>
      <FieldInput
        type={type}
        name={`field.${fieldId}`}
        label={name}
        hideLabel
        value={type === "multi_select" ? texts : (texts[0] ?? null)}
        options={field.options}
        people={people}
        rows={type === "long_text" ? 4 : 1}
        onChange={(next) => {
          setTouched(true);
          setUnread(cannotRead());
          setLeft(false);
          save.edit({ [fieldId]: next });
          // The arrows of a select pass every option on the way.
          const isChosen = ONE_CHOICE.includes(type) && !byKey.current;
          if (isChosen || type === "multi_select") save.save();
        }}
      />
      {isLeft ? (
        <>
          <Notice tone="error">
            {`${valueReason(type, ["?"])} Deine Eingabe ist nicht gespeichert.`}
          </Notice>
          <Button className="self-start" onClick={discard}>
            Verwerfen
          </Button>
        </>
      ) : (
        save.unsent &&
        !save.sending &&
        (save.state === "failed" || !isTouched) && (
          <SaveBar
            save={save}
            trigger={{ current: { focus: () => input()?.focus() } }}
            onDiscard={discard}
            current={told(save.current)}
            own={told(save.value)}
          />
        )
      )}
    </form>
  );
}
