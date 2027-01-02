import notTranslated from "./not-translated.json";

/**
 * False while parts of the app have German text only. Until then whoever has not chosen a language
 * gets German, and every other language is offered as incomplete. For the server only: the browser
 * has no use for the list.
 */
export const TRANSLATION_COMPLETE: boolean =
  (notTranslated as string[]).length === 0;
