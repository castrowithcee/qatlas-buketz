"use client";

import { useRef } from "react";
import { flushSync } from "react-dom";
import { NoScriptSubmit } from "@/app/_ui/form";
import { itemTitle, itemTitleLine } from "@/app/_ui/property";
import { ControlInput } from "../control-input";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useInPlace } from "./use-in-place";

/** The heading of a task, which opens as an input. */
export function TitleEditor({
  task,
  control,
}: {
  task: EditedTask;
  control: Control;
}) {
  const place = useInPlace(task, control);
  const { trigger, editing } = place;
  const input = useRef<HTMLDivElement>(null);
  function open() {
    // At once, because phones open the keyboard only while the tap is handled.
    flushSync(place.open);
    const field = input.current!.querySelector("input")!;
    field.focus();
    field.select();
  }
  return (
    <form
      {...place.form}
      data-control={control.name}
      className="flex min-w-0 flex-1 basis-40 flex-col gap-1"
    >
      {place.hidden}
      <div className="flex min-w-0 items-start gap-1 noscript:flex-wrap">
        <h2
          className={`min-w-0 flex-1 ${itemTitle} ${editing ? "hidden" : ""}`}
        >
          <button
            type="button"
            ref={trigger}
            data-tip="Titel ändern"
            aria-description="Titel ändern"
            onClick={open}
            className={`hover:bg-raise rounded-control min-h-target -ml-2 w-[calc(100%+0.5rem)] cursor-text px-2 text-left wrap-anywhere ${itemTitleLine}`}
          >
            {place.value.title?.[0] ?? place.confirmed.title}
          </button>
        </h2>
        <div
          ref={input}
          className={`min-w-0 flex-1 noscript:basis-full ${editing ? "" : "hidden noscript:block"}`}
        >
          <ControlInput
            control={control}
            values={place.value}
            hideLabel
            onChange={place.enter}
          />
        </div>
        <span className="min-h-target flex min-w-4 shrink-0 items-center">
          {place.mark}
        </span>
      </div>
      {place.bar}
      <NoScriptSubmit />
    </form>
  );
}
