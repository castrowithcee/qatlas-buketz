import type { Linter, Rule } from "eslint";

export declare const translatedText: Rule.RuleModule;
export declare const translatedTextConfig: (
  notTranslated: readonly string[],
) => Linter.Config;
