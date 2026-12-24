"use client";

import { useId, useRef } from "react";
import { Button } from "./button";
import { placeBox } from "./place-box";

/** A sign that opens a short explanation of what stands beside it. */
export function Hint({ title, children }: { title: string; children: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={button}
        look="quiet"
        icon="info"
        label={`Beschreibung von ${title}`}
        popoverTarget={id}
        className="ml-0.5 size-6! align-middle max-md:hidden pointer-coarse:size-[44px]!"
      />
      <div
        id={id}
        popover="auto"
        onToggle={({ currentTarget, newState }) => {
          if (newState === "open") {
            placeBox(currentTarget, button.current!.getBoundingClientRect());
          }
        }}
        className="border-line bg-surface text-fg rounded-box fixed inset-auto m-0 max-w-[min(20rem,calc(100vw-1rem))] overflow-y-auto border p-3 text-sm wrap-anywhere whitespace-pre-wrap shadow-lg"
      >
        {children}
      </div>
    </>
  );
}
