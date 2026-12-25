import type { AppEdit } from "./data";

/** Where useSave keeps what was entered in an app. It begins with the app, so that losing that finds all of it. */
export const appInputsKey = (accountId: string, appId: string) =>
  `${accountId}:app:${appId}:`;
export const pageInputsKey = (
  accountId: string,
  appId: string,
  pageId: string,
) => `${appInputsKey(accountId, appId)}page:${pageId}:`;

/** Those for the entries of a block, or of the page itself. */
export const inputsOf = (edit: AppEdit, blockId: string | null) =>
  `${edit.inputsKey}${blockId ?? ""}:`;

/** What a form of a block keeps below it. */
export const formInputsKey = (edit: AppEdit, blockId: string) =>
  `${inputsOf(edit, blockId)}form:`;

/** The key of one value below inputsOf. */
export const inputName = (entryId: string, fieldId: string) =>
  `${entryId}:field.${fieldId}`;
export function readInputName(name: string) {
  const [entryId = "", fieldId = ""] = name.split(":field.");
  return { entryId, fieldId };
}
