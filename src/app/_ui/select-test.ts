/** For tests: the native select behind a `Select`, which carries its value and takes a `change`. */
export function selectOf(trigger: HTMLElement): HTMLSelectElement {
  const select = trigger.parentElement!.querySelector("select");
  if (!select) throw new Error("This is no Select.");
  return select;
}
