/** The menu in the head of a page asks the line below its title to offer a further property. */
export const PROPERTY_ASKED = "qatlas-one:property";

export const askForProperty = () =>
  window.dispatchEvent(new Event(PROPERTY_ASKED));
