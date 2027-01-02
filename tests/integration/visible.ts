/** The markup of a page without its scripts, which carry every text of the frame for the browser. */
export const visible = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, "");
