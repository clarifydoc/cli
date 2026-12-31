/**
 * The tree-sitter parsers of the scripts, on a runtime of their own. A runtime starts once for each load of its module,
 * and the analyzer has to start its own (`startRuntime` in src/parsers/parser-manager.ts): a test that loads a script
 * shares its process with the analyzer. So the package's CommonJS build is taken here; the analyzer imports the other one.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let started;
const parsers = new Map();

/** The parser of a grammar's wasm file. `Parser.init` may run once: a second one breaks the parsers there are. */
function parserOf(wasm) {
  if (!parsers.has(wasm)) {
    parsers.set(wasm, (async () => {
      const { Language, Parser } = require("web-tree-sitter");
      await (started ??= Parser.init());
      const parser = new Parser();
      parser.setLanguage(await Language.load(require.resolve(wasm)));
      return parser;
    })());
  }
  return parsers.get(wasm);
}

export const typescriptParser = () => parserOf("tree-sitter-typescript/tree-sitter-typescript.wasm");
export const rustParser = () => parserOf("../../grammars/tree-sitter-rust/tree-sitter-rust.wasm");
