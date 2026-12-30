import type { TemplateKind } from "../rules";
import { readParts, type Part, type PartRow } from "../parts";
import brainstorm from "./brainstorm.json";
import campaign from "./campaign.json";
import clientProject from "./client-project.json";
import companyHandbook from "./company-handbook.json";
import contacts from "./contacts.json";
import decision from "./decision.json";
import engineering from "./engineering.json";
import flowchart from "./flowchart.json";
import household from "./household.json";
import householdBudget from "./household-budget.json";
import howTo from "./how-to.json";
import inventory from "./inventory.json";
import meeting from "./meeting.json";
import onboarding from "./onboarding.json";
import people from "./people.json";
import personalPlan from "./personal-plan.json";
import retrospective from "./retrospective.json";
import softwareProject from "./software-project.json";

/**
 * The templates that come with the app, one file each: what app.template and app.template_part keep of a saved one,
 * without files and images. A new one is a file and an entry here, which index.test.ts checks. Its id and those of its
 * parts are its own for good, because workspaces remember by the id of the template that they have switched it off.
 * Whoever changes the content raises its version. Without database access.
 */

export type BuiltIn = {
  id: string;
  kind: TemplateKind;
  name: string;
  description: string;
  version: number;
  parts: Part[];
};

type File = Omit<BuiltIn, "parts"> & {
  format: number;
  parts: (Omit<PartRow, "content" | "symbolImage" | "symbolImageType"> & {
    content: unknown;
  })[];
};

const FILES = [
  meeting,
  howTo,
  decision,
  onboarding,
  softwareProject,
  campaign,
  clientProject,
  personalPlan,
  companyHandbook,
  people,
  engineering,
  household,
  contacts,
  inventory,
  householdBudget,
  brainstorm,
  flowchart,
  retrospective,
] as unknown as File[];

export const BUILT_INS: BuiltIn[] = FILES.map(({ format, parts, ...about }) => {
  const read = readParts(
    format,
    parts.map((part) => ({
      ...part,
      content: JSON.stringify(part.content),
      ...{ symbolImage: null, symbolImageType: null },
    })),
  );
  if (!read) throw new Error(`${about.name} has a format of the future`);
  return { ...about, parts: read };
});

/** How much of everything it is made of. */
export function countParts({ parts }: BuiltIn) {
  const ofKind = <K extends Part["kind"]>(kind: K) =>
    parts.filter(
      (part): part is Extract<Part, { kind: K }> => part.kind === kind,
    );
  const tables = ofKind("base").flatMap(({ base }) => base.tables);
  return {
    parts: ofKind("page").length + ofKind("board").length,
    tasks: ofKind("task").length,
    tables: tables.length,
    /** Fields and views of its tables. */
    fields: tables.reduce(
      (sum, { fields, views }) => sum + fields.length + views.length,
      0,
    ),
    apps: ofKind("base_app").length,
    entries: ofKind("base_entries").reduce((sum, { count }) => sum + count, 0),
  };
}
