/** Markdown to a syntax tree. */

import type { Root } from "mdast";
import type { Construct, State, TokenizeContext } from "micromark-util-types";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified, type Processor } from "unified";
import { addressAt } from "./address";
import { containers } from "./parser-containers";
import { codeOf, forEach, limitNesting, limits, WORD } from "./parser-limits";

/** Replaces the constructs of the library, which look ahead to the end of the address at every punctuation mark. */
function bareAddress(source: string): Construct {
  const find = ({ previous, now }: TokenizeContext) =>
    addressAt(
      source,
      now().offset,
      // Line endings and tabs have negative codes.
      previous === null || previous < 0 ? " " : String.fromCharCode(previous),
    );
  return {
    previous() {
      return find(this) !== null;
    },
    tokenize(effects, ok, nok) {
      const address = find(this);
      if (!address) return nok;
      let { length } = address;
      const inside: State = (code) => {
        if (length-- > 0 && code !== null && code >= 0) {
          effects.consume(code);
          return inside;
        }
        effects.exit(address.type);
        effects.exit("literalAutolink");
        return ok(code);
      };
      return (code) => {
        effects.enter("literalAutolink");
        effects.enter(address.type);
        return inside(code);
      };
    },
  };
}

function adapt(this: Processor, source: string) {
  const data = this.data();
  const colon = codeOf(":");
  const extensions = (data.micromarkExtensions ?? []).map((extension) => {
    const { flow = {}, text = {} } = extension;
    const directives = [flow[colon] ?? []].flat();
    return {
      ...extension,
      flow: {
        ...flow,
        [colon]: directives.map((it) => (it.concrete ? limitNesting(it) : it)),
      },
      text: Object.fromEntries(
        Object.entries(text).map(([code, constructs]) => [
          code,
          [constructs ?? []]
            .flat()
            .filter(({ name }) => !name?.endsWith("Autolink")),
        ]),
      ),
    };
  });
  data.micromarkExtensions = [
    ...extensions,
    { text: forEach(WORD, bareAddress(source)) },
    containers(source),
    limits(source),
  ];
  // Drops the pass that looks for addresses in finished text, where an escaped one looks like any other.
  data.fromMarkdownExtensions = data.fromMarkdownExtensions
    ?.flat()
    .map((extension) => ({ ...extension, transforms: [] }));
}

/** Takes line feeds as the only line endings and no byte order mark. Throws `LimitError`. */
export function parseMarkdown(source: string): Root {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkDirective)
    .use(adapt, source)
    .parse(source);
}
