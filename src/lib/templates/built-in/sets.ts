import type { WorkspaceSet } from "@/lib/workspaces/begin-rules";
import brainstorm from "./brainstorm.json";
import clientProject from "./client-project.json";
import companyHandbook from "./company-handbook.json";
import contacts from "./contacts.json";
import engineering from "./engineering.json";
import household from "./household.json";
import householdBudget from "./household-budget.json";
import people from "./people.json";
import personalPlan from "./personal-plan.json";
import softwareProject from "./software-project.json";

/**
 * Which templates a new workspace begins with, by their ids. Whatever is a place of its own needs nothing but its id.
 * A page or board names with `into` the template of the same set in whose place it goes, further up in the list.
 * sets.test.ts checks this.
 */

export type SetEntry = { id: string; into?: string };

export const BUILT_IN_SETS: Record<WorkspaceSet, SetEntry[]> = {
  private: [
    { id: household.id },
    { id: personalPlan.id },
    { id: householdBudget.id },
  ],
  team: [
    { id: engineering.id },
    { id: softwareProject.id },
    { id: brainstorm.id, into: softwareProject.id },
  ],
  company: [
    { id: companyHandbook.id },
    { id: people.id },
    { id: clientProject.id },
    { id: contacts.id },
  ],
};
