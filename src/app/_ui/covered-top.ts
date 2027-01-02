/** How much of the window the bar at its top covers, in pixels. */
export const coveredTop = () =>
  parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
