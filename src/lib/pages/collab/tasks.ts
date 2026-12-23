/** What the conversion process can do. Everything takes and gives plain data. */

import { splitTitle } from "../format/split-title";
import {
  descriptionState,
  findDescriptionBase,
  mergeDescription,
  openDescription,
  prepareDescription,
} from "./description";
import { legacyState } from "./legacy";
import { mergeWrite } from "./merge";
import { openPage, renderPage } from "./output";
import { prepareWrite } from "./prepare";

const convertMarkdown = (input: { pageId: string; markdown: string }) =>
  legacyState(input.pageId, input.markdown);

export const TASKS = {
  openPage,
  renderPage,
  prepareWrite,
  mergeWrite,
  convertMarkdown,
  splitTitle,
  descriptionState,
  findDescriptionBase,
  mergeDescription,
  openDescription,
  prepareDescription,
};
export type Tasks = typeof TASKS;
