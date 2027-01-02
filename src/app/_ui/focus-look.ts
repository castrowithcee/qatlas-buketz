const MOVING = /^(Tab|Arrow(Up|Down|Left|Right))$/;

/**
 * Notes on the page whether it was last used by a pointer, which browsers do not tell for fields: for them
 * `:focus-visible` always applies. Without this note every focus is clearly marked. Nothing is stored in the browser,
 * which guests are promised.
 */
export function watchFocusLook({ document }: Window) {
  const set = (isPointer: boolean) =>
    document.documentElement.toggleAttribute("data-pointer", isPointer);
  document.addEventListener("pointerdown", () => set(true), true);
  document.addEventListener(
    "keydown",
    ({ key, target }) => {
      if (!MOVING.test(key)) return;
      // In a text the arrows move the cursor and not the focus.
      if (key !== "Tab" && target instanceof HTMLElement && isText(target)) {
        return;
      }
      set(false);
    },
    true,
  );
}

const isText = (element: HTMLElement) =>
  element.isContentEditable ||
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement &&
    !/^(checkbox|radio|range|button|submit|reset|color|file)$/.test(
      element.type,
    ));
