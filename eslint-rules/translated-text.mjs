// Text that people read belongs in src/i18n/messages, and formats in src/i18n/formats.ts.

// Props and properties whose value is shown or read out.
const READABLE =
  /^(aria-(label|description|placeholder|roledescription|valuetext)|alt|title|label|placeholder|tip|data-tip|empty|confirm|submit|hint|note|intro|detail|legend|announcement|description|heading|summary|caption|message|text|reach|loss)$|(Label|Title|Hint|Note|Message)$/;

// The name of the product and of keys read the same in every language.
const SAME_EVERYWHERE =
  /\b(Qatlas( One)?|Enter|Esc|Tab|Strg|Ctrl|Shift|Alt|Cmd|Entf)\b/g;

const NOT_SHOWN =
  /^(className|class|href|src|d|id|key|name|type|role|rel|data-testid)$/;

// Only words that are no English ones.
const GERMAN_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}_./-])(${[
    "der das und oder nicht ist sind ein eine einen einem einer eines kein keine keinen",
    "für mit von zum zur auf aus bei nach dem des wird werden wurde kann darf muss bitte noch schon nur alle",
    "neu neue neuen speichern abbrechen bearbeiten anlegen entfernen suchen",
    "aufgabe aufgaben seite seiten datei dateien projekt projekte bereich bereiche papierkorb",
    "einstellungen konto anmelden weiter fertig kommentar beschreibung titel mitglieder rolle gruppe",
  ]
    .join(" ")
    .split(" ")
    .flatMap((word) => [word, word[0].toUpperCase() + word.slice(1)])
    .join("|")})(?![\\p{L}\\p{N}_/-])`,
  "u",
);

function isGerman(text) {
  // A path, an id or a lone lowercase value is no sentence.
  if (/^[\w.#?&=:%/-]*$/.test(text) && !/^\p{Lu}\p{Ll}+\.?$/u.test(text)) {
    return false;
  }
  if (/[äöüÄÖÜß]/.test(text)) return /\p{L}{2}/u.test(text);
  return GERMAN_WORD.test(text);
}

const isReadable = (text) => /\p{L}/u.test(text.replace(SAME_EVERYWHERE, ""));

/** The fixed strings that an expression can result in, without those inside calls. */
function fixedTexts(node) {
  switch (node?.type) {
    case "Literal":
      return typeof node.value === "string" ? [[node, node.value]] : [];
    case "TemplateLiteral":
      return [
        [node, node.quasis.map((quasi) => quasi.value.cooked).join(" ")],
        ...node.expressions.flatMap(fixedTexts),
      ];
    case "ConditionalExpression":
      return [node.consequent, node.alternate].flatMap(fixedTexts);
    case "LogicalExpression":
      return (
        node.operator === "&&" ? [node.right] : [node.left, node.right]
      ).flatMap(fixedTexts);
    case "BinaryExpression":
      return node.operator === "+"
        ? [node.left, node.right].flatMap(fixedTexts)
        : [];
    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return fixedTexts(node.expression);
    case "JSXExpressionContainer":
      return fixedTexts(node.expression);
    default:
      return [];
  }
}

const nameOf = (node) =>
  node.type === "JSXNamespacedName"
    ? `${node.namespace.name}:${node.name.name}`
    : (node.name ?? node.value);

/** Whether a string is never shown: a module, a type, a key or a technical attribute. */
function isTechnical(node) {
  const { parent } = node;
  if (
    parent.type === "ImportDeclaration" ||
    parent.type === "ImportExpression" ||
    parent.type === "ExportNamedDeclaration" ||
    parent.type === "ExportAllDeclaration" ||
    parent.type === "TSLiteralType"
  ) {
    return true;
  }
  if (parent.type === "Property" && parent.key === node) return true;
  for (let up = parent; up; up = up.parent) {
    if (up.type === "JSXAttribute") return NOT_SHOWN.test(nameOf(up.name));
    if (up.type === "JSXElement" || up.type === "BlockStatement") return false;
  }
  return false;
}

export const translatedText = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      text: "Fixed text: put it into src/i18n/messages (see src/i18n/GLOSSARY.md).",
      german:
        "German text: put it into src/i18n/messages (see src/i18n/GLOSSARY.md).",
      format: "Fixed format: use src/i18n/formats.ts.",
    },
  },
  create(context) {
    const inApp = /\/src\/app\//.test(context.filename.replaceAll("\\", "/"));
    const reported = new Set();
    const report = (node, messageId) => {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({ node, messageId });
    };
    const shown = (expression) => {
      for (const [node, text] of fixedTexts(expression)) {
        if (isReadable(text)) report(node, "text");
      }
    };
    const german = (node, text) => {
      if (!isTechnical(node) && isGerman(text.trim())) report(node, "german");
    };
    const format = (node) => {
      const { callee } = node;
      if (
        callee.type === "MemberExpression" &&
        (callee.object.name === "Intl" ||
          /^(toLocale\w*|localeCompare)$/.test(callee.property.name))
      ) {
        report(node, "format");
      }
    };
    const app = {
      JSXText(node) {
        if (isReadable(node.value)) report(node, "text");
      },
      JSXExpressionContainer(node) {
        const { type } = node.parent;
        if (type === "JSXElement" || type === "JSXFragment") {
          shown(node.expression);
        }
      },
      JSXAttribute(node) {
        if (READABLE.test(nameOf(node.name))) shown(node.value);
      },
      Property(node) {
        if (
          node.parent.type === "ObjectExpression" &&
          !node.computed &&
          READABLE.test(nameOf(node.key)) &&
          // A lone lowercase word is an id or the key of a message.
          !/^[a-z][\w.-]*$/.test(
            node.value.value ?? node.value.expression?.value,
          )
        ) {
          shown(node.value);
        }
      },
    };
    const all = {
      "Literal:exit"(node) {
        if (typeof node.value === "string") german(node, node.value);
      },
      "TemplateLiteral:exit"(node) {
        german(node, node.quasis.map((quasi) => quasi.value.cooked).join(" "));
      },
      "JSXText:exit"(node) {
        german(node, node.value);
      },
      CallExpression: format,
      NewExpression: format,
    };
    // The checks of src/app run on entering, so that they report first.
    return inApp ? { ...app, ...all } : all;
  },
};

const escape = (path) => path.replace(/[[\]{}()*?!+@|]/g, "\\$&");

/** The rule for all of src/ but the tests, the texts and what `notTranslated` lists: folders end with "/". */
export const translatedTextConfig = (notTranslated) => ({
  files: ["src/**/*.{ts,tsx}"],
  ignores: [
    "src/i18n/**",
    "src/**/*.test.{ts,tsx}",
    ...notTranslated.map(
      (entry) => escape(entry) + (entry.endsWith("/") ? "**" : ""),
    ),
  ],
  plugins: { qatlas: { rules: { "translated-text": translatedText } } },
  rules: { "qatlas/translated-text": "error" },
});
