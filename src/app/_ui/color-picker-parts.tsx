"use client";

import { useState } from "react";
import {
  ColorArea,
  ColorField,
  ColorPicker,
  ColorSlider,
  ColorThumb,
  I18nProvider,
  Input,
  parseColor,
  SliderTrack,
} from "react-aria-components";
import type { ColorPickerProps } from "./color-picker";
import { controlClass } from "./control-class";

const thumb =
  "size-5 rounded-full border-[2.5px] border-white shadow-[0_0_0_1px_#0006] forced-color-adjust-none data-focus-visible:outline-2 data-focus-visible:outline-offset-2 data-focus-visible:outline-accent pointer-coarse:size-7";

const hexOf = (color: ReturnType<typeof parseColor>) =>
  color.toString("hex").toLowerCase();

/** Only `ColorPicker` uses it. */
export function ColorPickerParts({ value, onChange, label }: ColorPickerProps) {
  // Kept as HSB: a hex value of black or white has no hue to return to.
  const [own, setOwn] = useState(() => ({
    value,
    color: parseColor(value).toFormat("hsb"),
  }));
  if (own.value !== value) {
    const color = parseColor(value).toFormat("hsb");
    setOwn({ value, color: hexOf(own.color) === value ? own.color : color });
  }
  return (
    <I18nProvider locale="de-DE">
      <ColorPicker
        value={own.color}
        onChange={(color) => {
          const hex = hexOf(color);
          setOwn({ value: hex, color: color.toFormat("hsb") });
          if (hex !== value) onChange(hex);
        }}
      >
        <div className="flex flex-col gap-3">
          <ColorArea
            aria-label={label}
            colorSpace="hsb"
            xChannel="saturation"
            yChannel="brightness"
            className="rounded-control h-48 w-full forced-color-adjust-none"
          >
            <ColorThumb className={thumb} />
          </ColorArea>
          <ColorSlider
            aria-label="Farbton"
            colorSpace="hsb"
            channel="hue"
            className="px-2.5 pointer-coarse:px-3.5"
          >
            <SliderTrack className="h-4 w-full rounded-full forced-color-adjust-none pointer-coarse:h-6">
              <ColorThumb className={`${thumb} top-1/2`} />
            </SliderTrack>
          </ColorSlider>
          <ColorField aria-label="Farbwert">
            <Input className={controlClass} />
          </ColorField>
        </div>
      </ColorPicker>
    </I18nProvider>
  );
}
