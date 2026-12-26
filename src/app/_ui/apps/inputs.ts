import { unsentBelow } from "../use-save";
import type { AppEdit } from "./data";

/** Where useSave keeps what was entered in an app. It begins with the app, so that losing that finds all of it. */
const appsKey = (accountId: string) => `${accountId}:app:`;
export const appInputsKey = (accountId: string, appId: string) =>
  `${appsKey(accountId)}${appId}:`;
/** The ids of all apps that have something there which is not sent. */
export const appsWithInputs = (accountId: string) => [
  ...new Set(
    unsentBelow(appsKey(accountId)).map(({ name }) => name.split(":")[0]!),
  ),
];
export const pageInputsKey = (
  accountId: string,
  appId: string,
  pageId: string,
) => `${appInputsKey(accountId, appId)}page:${pageId}:`;

/** Those for the entries of a block, or of the page itself. */
export const inputsOf = (
  edit: Pick<AppEdit, "inputsKey">,
  blockId: string | null,
) => `${edit.inputsKey}${blockId ?? ""}:`;

/** What a form of a block keeps below it. */
export const formInputsKey = (
  edit: Pick<AppEdit, "inputsKey">,
  blockId: string,
) => `${inputsOf(edit, blockId)}form:`;

/** The key of one value below inputsOf. */
export const inputName = (entryId: string, fieldId: string) =>
  `${entryId}:field.${fieldId}`;
export function readInputName(name: string) {
  const [entryId = "", fieldId = ""] = name.split(":field.");
  return { entryId, fieldId };
}
