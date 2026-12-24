import { isMoment, type Type } from "../types";
import { isTimeUnit, parseUnit } from "../dates";
import type { Call } from "./define";

export const anyMoment = ({ types }: Call) => types.some(isMoment);

/** A day and a moment only meet in a zone. */
export const mixed = ({ types }: Call) =>
  isMoment(types[0] as Type) !== isMoment(types[1] as Type);

/** Whether a unit can be shorter than a day, which only a known one rules out. */
export const mayBeTime = ({ constant }: Call, argument: number) => {
  const name = constant(argument);
  const known = typeof name === "string" ? parseUnit(name) : null;
  return known === null || isTimeUnit(known);
};
