/** Without server code, so client components can use it too. The limits are those of app.inspection. */

/**
 * The rules of a workspace for looking into personal areas, with their values from strict to loose. A
 * looser value counts only LOOSENED_AFTER_DAYS later, see app.change_inspection_rule.
 */
export const INSPECTION_RULES = {
  /** Nobody gets in, or whoever has the right and gives a reason. */
  access: ["off", "reason"],
  /** Whether somebody else with the right has to agree first. */
  second_person: ["on", "off"],
  /** When the member hears of it. After the end means 30 days after the opening at the latest. */
  notify: ["now", "after_end"],
  /** How long the log is kept after the end. */
  keep_months: ["unlimited", "36", "24", "12"],
} as const;
export type InspectionRule = keyof typeof INSPECTION_RULES;
export type InspectionRules = {
  [Rule in InspectionRule]: (typeof INSPECTION_RULES)[Rule][number];
} & {
  /** What the workspace itself says about it, plain text. */
  notice: string;
};

/** Whether the change waits, as app.loosens_inspection decides. */
export const loosens = (
  rule: InspectionRule,
  before: string,
  after: string,
) => {
  const values: readonly string[] = INSPECTION_RULES[rule];
  return values.indexOf(after) > values.indexOf(before);
};

export const LOOSENED_AFTER_DAYS = 7;
export const INSPECTION_REASON_MAX_LENGTH = 2000;
export const INSPECTION_NOTICE_MAX_LENGTH = 2000;

/** What the log names as opened or copied. */
export const INSPECTED_KINDS = [
  "area",
  "project",
  "page",
  "task",
  "board",
  "file",
  "base",
  /** With its entries. */
  "base_table",
  "base_entry",
] as const;
export type InspectedKind = (typeof INSPECTED_KINDS)[number];
