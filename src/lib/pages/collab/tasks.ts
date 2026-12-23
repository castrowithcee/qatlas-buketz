/** What the conversion process can do. Everything takes and gives plain data. */

import { splitTitle } from "../format/split-title";
import { comparePages } from "./compare";
import { mergeWrite } from "./merge";
import { openPage, renderPage } from "./output";
import { prepareWrite } from "./prepare";
import { prepareRestore } from "./restore";

export const TASKS = {
  openPage,
  renderPage,
  comparePages,
  prepareWrite,
  prepareRestore,
  mergeWrite,
  splitTitle,
};
export type Tasks = typeof TASKS;
