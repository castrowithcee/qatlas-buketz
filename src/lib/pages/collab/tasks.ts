/** What the conversion process can do. Everything takes and gives plain data. */

import { analyzeDocuments } from "@/lib/import/pages/analyze";
import { readArchivePages } from "@/lib/import/pages/archive-page";
import { linkDocuments } from "@/lib/import/pages/linked";
import { splitTitle } from "../format/split-title";
import { comparePages } from "./compare";
import {
  compactDescription,
  descriptionState,
  findDescriptionBase,
  mergeDescription,
  openDescription,
  prepareDescription,
} from "./description";
import { hideTargets } from "./hide-targets";
import { legacyState } from "./legacy";
import { countMentions } from "./mentions";
import { mergeWrite } from "./merge";
import { openPage, renderPage } from "./output";
import { prepareWrite } from "./prepare";
import { relinkFiles } from "./relink";
import { prepareRestore } from "./restore";

const convertMarkdown = (input: { pageId: string; markdown: string }) =>
  legacyState(input.pageId, input.markdown);

export const TASKS = {
  openPage,
  renderPage,
  hideTargets,
  comparePages,
  prepareWrite,
  prepareRestore,
  relinkFiles,
  mergeWrite,
  convertMarkdown,
  countMentions,
  splitTitle,
  analyzeDocuments,
  linkDocuments,
  readArchivePages,
  compactDescription,
  descriptionState,
  findDescriptionBase,
  mergeDescription,
  openDescription,
  prepareDescription,
};
export type Tasks = typeof TASKS;
