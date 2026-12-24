import { mostSimilar } from "../similar";
import { fold } from "../values";
import { dateFunctions } from "./date";
import type { FormulaFunction, FunctionDefinition } from "./define";
import { listFunctions } from "./list";
import { logicFunctions } from "./logic";
import { numberFunctions } from "./number";
import { textFunctions } from "./text";
import { variableFunctions } from "./variables";

export const DEFINITIONS: readonly FunctionDefinition[] = [
  ...logicFunctions,
  ...textFunctions,
  ...numberFunctions,
  ...dateFunctions,
  ...listFunctions,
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
