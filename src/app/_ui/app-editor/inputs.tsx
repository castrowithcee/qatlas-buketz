import { useRef, useState } from "react";
import { Field, TextArea } from "../form";
import { Icon } from "../icons";

let visits = 0;

/** The same for everything that is one step back together. */
export const nextVisit = () => ++visits;

/**
 * An input that keeps what is in it until it is left, whatever the document says meanwhile. visit is the same for
 * everything that is entered until then, so that it is one step back.
 */
function useTyped() {
  const [text, setText] = useState<string | null>(null);
  const visit = useRef(0);
  return {
    text,
    setText,
    visit,
    onFocus: () => {
      visit.current = nextVisit();
    },
    onBlur: () => setText(null),
  };
}

/** Takes every number that fits at once. Anything else stays as it was entered until the input is left. */
export function NumberInput({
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
  onChange: (value: number, visit: number) => void;
}) {
  const { text, setText, visit, onFocus, onBlur } = useTyped();
  return (
    <Field
      {...{ label, min, max, onFocus, onBlur }}
      type="number"
      inputMode="numeric"
      value={text ?? value}
      onChange={({ target }) => {
        setText(target.value);
        const entered = target.valueAsNumber;
        if (Number.isInteger(entered) && entered >= min && entered <= max) {
          onChange(entered, visit.current);
        }
      }}
    />
  );
}

/** With `emptyNote` an empty text is not taken, and the note says why. */
export function TextInput({
  label,
  value,
  maxLength,
  multiline = false,
  emptyNote,
  onChange,
  ...input
}: {
  label: string;
  value: string;
  maxLength: number;
  multiline?: boolean;
  emptyNote?: string;
  onChange: (value: string, visit: number) => void;
  "data-page-name"?: boolean;
}) {
  const { text, setText, visit, onFocus, onBlur } = useTyped();
  const isRefused = emptyNote !== undefined && text?.trim() === "";
  const Input = multiline ? TextArea : Field;
  return (
    <div className="flex flex-col gap-1">
      <Input
        {...input}
        {...{ label, maxLength, onFocus, onBlur }}
        autoComplete="off"
        aria-invalid={isRefused || undefined}
        value={text ?? value}
        onChange={({ target }: { target: { value: string } }) => {
          setText(target.value);
          if (emptyNote === undefined || target.value.trim() !== "") {
            onChange(target.value, visit.current);
          }
        }}
      />
      {isRefused && (
        <p role="alert" className="text-negative text-xs">
          {emptyNote}
        </p>
      )}
    </div>
  );
}

/** Why the server does not take something, beside it. The message above the editor announces it already. */
export function Problems({ problems }: { problems: string[] }) {
  return problems.map((problem) => (
    <p
      key={problem}
      data-problem
      className="bg-negative-soft text-negative rounded-box flex items-start gap-2 p-3 text-sm"
    >
      <Icon name="warning" className="mt-0.5 size-4" />
      <span className="min-w-0 break-words">{problem}</span>
    </p>
  ));
}
