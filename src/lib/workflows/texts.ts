import { createTranslator } from "next-intl";
import type { Locale } from "@/i18n/locales";
import { loadMessages } from "@/i18n/messages";
import type { Finding } from "./check";
import {
  outletsOf,
  PLAIN_TYPES,
  type Directory,
  type Setting,
} from "./directory";
import type { Workflow } from "./schema";

/** The texts of workflows by keys that the directory makes up, which the types of next-intl cannot know. */
export type WorkflowTexts = {
  (key: string, values?: Record<string, string>): string;
  has: (key: string) => boolean;
};

export async function loadWorkflowTexts(
  locale: Locale,
): Promise<WorkflowTexts> {
  const t = createTranslator({
    locale,
    messages: await loadMessages(locale, ["workflows"]),
    namespace: "workflows",
  });
  return t as unknown as WorkflowTexts;
}

/** The kinds of settings. Each has a text about what it takes. */
export const SETTING_KINDS = [
  "text",
  "choice",
  "id",
  "field",
  "value",
  "person",
  "data",
  "conditions",
  "cases",
  "time",
] as const satisfies readonly Setting["kind"][];

/** The directory with a name for everything in it, as the API and an editor take it. */
export function describeDirectory(directory: Directory, t: WorkflowTexts) {
  const named = <T extends { name: string }>(
    texts: string,
    all: readonly T[],
  ) => all.map((one) => ({ ...one, label: t(`${texts}.${one.name}`) }));
  return {
    kinds: SETTING_KINDS.map((kind) => ({ kind, help: t(`kinds.${kind}`) })),
    types: [
      ...PLAIN_TYPES.map((type) => ({ type, label: t(`types.${type}`) })),
      ...directory.areas
        .flatMap(({ objects = [] }) => objects)
        .map((object) => ({
          ...object,
          label: t(`types.${object.type}`),
          fields: named(`fields.${object.type}`, object.fields),
        })),
    ],
    areas: directory.areas.map(({ area }) => ({
      area,
      label: t(`areas.${area}`),
    })),
    steps: directory.areas.flatMap(({ area, steps }) =>
      steps.map((step) => ({
        ...step,
        area,
        label: t(`steps.${step.type}.label`),
        help: t(`steps.${step.type}.help`),
        settings: step.settings.map((setting) => {
          const texts = `steps.${step.type}.settings.${setting.name}`;
          return {
            ...setting,
            label: t(`${texts}.label`),
            ...(t.has(`${texts}.help`) && { help: t(`${texts}.help`) }),
            ...(setting.kind === "choice" && {
              choices: setting.choices.map((value) => ({
                value,
                label: t(`choices.${setting.name}.${value}`),
              })),
            }),
          };
        }),
        outlets: step.outlets.map((outlet) =>
          "name" in outlet
            ? { ...outlet, label: t(`outlets.${outlet.name}`) }
            : outlet,
        ),
        data: named("data", step.data),
      })),
    ),
  };
}

/** The findings with a text for people. */
export const describeFindings = (
  findings: Finding[],
  { steps }: Workflow,
  directory: Directory,
  t: WorkflowTexts,
) =>
  findings.map((finding) => {
    const { code, stepId, setting, value } = finding;
    const step = steps.find(({ id }) => id === stepId);
    const type = step && directory.step(step.type);
    return {
      ...finding,
      message: t(`findings.${code}`, {
        setting:
          type && setting
            ? t(`steps.${type.type}.settings.${setting}.label`)
            : "",
        value: value ?? "",
        outlets: type ? outletsOf(type, step).join(", ") : "",
      }),
    };
  });
