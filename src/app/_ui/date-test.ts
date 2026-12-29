/** For tests: the native input behind a `DateField` or `TimeField`, which carries its value and takes a `change`. */
export function dateInputOf(shown: HTMLElement): HTMLInputElement {
  const input =
    shown.parentElement!.querySelector<HTMLInputElement>("input[aria-hidden]");
  if (!input) throw new Error("This is no DateField and no TimeField.");
  return input;
}
