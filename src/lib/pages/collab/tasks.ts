/** What the conversion process can do. Everything takes and gives plain data. */

import { splitTitle } from "../format/split-title";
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
};
export type Tasks = typeof TASKS;
