import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const restrictedSyntax = [
  {
    selector: "ImportExpression[source.value=/^@excalidraw/]",
    message: "Use src/app/_ui/board/board-editor.ts.",
  },
  {
    selector: "JSXOpeningElement[name.name='select']",
    message:
      "The list of a native select looks different in every browser. Use Select of src/app/_ui/choice.tsx.",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(input|Field)$/] > JSXAttribute[name.name='type'] Literal[value=/^(date|time|datetime-local)$/]",
    message:
      "The calendar of the browser looks different in every one. Use DateField or DatePeriod of src/app/_ui/date-field.tsx, or TimeField of time-field.tsx.",
  },
  {
    selector:
      "JSXOpeningElement[name.name=/^(input|Field)$/] > JSXAttribute[name.name='type'] Literal[value='color']",
    message:
      "The color picker of the browser looks different in every one. Use ColorPicker of src/app/_ui/color-picker.tsx.",
  },
];

const nativeTitle = {
  selector:
    "JSXOpeningElement[name.name=/^[a-z]/][name.name!='iframe'] > JSXAttribute[name.name='title']",
  message:
    "The explanation of the browser looks different in every one. Use data-tip, which src/app/_ui/tooltips.tsx shows.",
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // It does not know aria-description of ARIA 1.3, which says what data-tip adds to a name.
    rules: { "jsx-a11y/role-supports-aria-props": "off" },
  },
  {
    // One file knows the editor of boards, and only an open board loads it.
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/app/_ui/board/excalidraw-adapter{,.test}.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@excalidraw/*"],
              message: "Use src/app/_ui/board/board-editor.ts.",
            },
            {
              group: ["**/excalidraw-adapter"],
              message: "Use loadSurface of src/app/_ui/board/load-surface.ts.",
            },
          ],
        },
      ],
      "no-restricted-syntax": ["error", ...restrictedSyntax, nativeTitle],
    },
  },
  {
    // Temporary: these still use title until the work going on in them has landed.
    // The brackets of a route folder would be a character class of the glob.
    files: [
      "src/app/_ui/chat/emoji-list.tsx",
      "src/app/_ui/page-property.tsx",
      "src/app/**/aufgaben/detail/title-editor.tsx",
      "src/app/**/aufgaben/detail/value-form.tsx",
    ],
    rules: { "no-restricted-syntax": ["error", ...restrictedSyntax] },
  },
  globalIgnores([
    ".next/**",
    "dist/**",
    "node_modules/**",
    "coverage/**",
    "test-results/**",
    "playwright-report/**",
    "next-env.d.ts",
  ]),
]);
