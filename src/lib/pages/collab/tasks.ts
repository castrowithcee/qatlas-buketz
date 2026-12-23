/** What the conversion process can do. Everything takes and gives plain data. */

import { mergeWrite } from "./merge";
import { openPage, renderPage } from "./output";
import { prepareWrite } from "./prepare";

export const TASKS = { openPage, renderPage, prepareWrite, mergeWrite };
export type Tasks = typeof TASKS;
