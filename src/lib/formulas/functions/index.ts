import { mostSimilar } from "../similar";
import { fold } from "../values";
import { dateFunctions } from "./date";
import { calendarFunctions } from "./date-parts";
import { dateTextFunctions } from "./date-text";
import type { FormulaFunction, FunctionDefinition } from "./define";
import { listFunctions } from "./list";
import { moreListFunctions } from "./list-more";
import { logicFunctions } from "./logic";
import { moreLogicFunctions } from "./logic-more";
import { mathFunctions } from "./math";
import { numberFunctions } from "./number";
import { textFunctions } from "./text";
import { moreTextFunctions } from "./text-more";
import { searchFunctions } from "./text-search";
import { variableFunctions } from "./variables";
import { workdayFunctions } from "./workdays";

export const DEFINITIONS: readonly FunctionDefinition[] = [
  ...logicFunctions,
  ...moreLogicFunctions,
  ...textFunctions,
  ...moreTextFunctions,
  ...searchFunctions,
  ...numberFunctions,
  ...mathFunctions,
  ...dateFunctions,
  ...calendarFunctions,
  ...dateTextFunctions,
  ...workdayFunctions,
  ...listFunctions,
  ...moreListFunctions,
  ...variableFunctions,
];

const byName = new Map(
  DEFINITIONS.map((definition) => [definition.name, definition]),
);

export const findFunction = (name: string) => byName.get(name.toUpperCase());

/** Also finds a function by one of its keywords, as in SUMME. */
export function similarFunction(name: string): string | null {
  const word = fold(name);
  const described = DEFINITIONS.find(({ keywords }) => keywords.includes(word));
  return described?.name ?? mostSimilar(name, byName.keys());
}

/** For the editor and for agents. */
export const FORMULA_FUNCTIONS: readonly FormulaFunction[] = DEFINITIONS.map(
  ({ name, group, syntax, description, examples, keywords }) => ({
    name,
    group,
    syntax,
    description,
    examples: examples.map(([formula, result]) => ({ formula, result })),
    keywords,
  }),
);
