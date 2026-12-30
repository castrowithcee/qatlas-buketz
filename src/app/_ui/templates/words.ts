import type { TemplateKind } from "@/lib/templates/rules";

/** What is said about a template of each kind. A new kind of template adds its row. */
export const TEMPLATE_WORDS: Record<
  TemplateKind,
  {
    one: string;
    /** As the object of a sentence. */
    original: string;
    make: string;
    /** How to save one, for where there is none yet. */
    howTo: string;
  }
> = {
  page: {
    one: "Seite",
    original: "diese Seite",
    make: "Seite aus Vorlage",
    howTo: "Speichere eine Seite über ihr Menü mit „Als Vorlage speichern“.",
  },
  board: {
    one: "Board",
    original: "dieses Board",
    make: "Board aus Vorlage",
    howTo: "Speichere ein Board über sein Menü mit „Als Vorlage speichern“.",
  },
};

export const SAVE_TEMPLATE = {
  id: "save-template",
  label: "Als Vorlage speichern",
  icon: "template" as const,
};
