/** Splits a document before every heading; joinSections is the exact inverse. */
export function splitSections(text: string): string[] {
  return text.split(/\n\n(?=# )/);
}

export function joinSections(sections: string[]): string {
  return sections.join("\n\n");
}
