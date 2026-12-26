/** The tree-sitter parsers of the scripts. */
import { createRequire } from "node:module";

let started;
const parsers = new Map();

/** The parser of a grammar's wasm file. `Parser.init` may run once in a process: a second one breaks the parsers there are. */
function parserOf(wasm) {
  if (!parsers.has(wasm)) {
    parsers.set(wasm, (async () => {
      const { Language, Parser } = await import("web-tree-sitter");
      await (started ??= Parser.init());
      const parser = new Parser();
      parser.setLanguage(await Language.load(createRequire(import.meta.url).resolve(wasm)));
      return parser;
    })());
  }
  return parsers.get(wasm);
}

export const typescriptParser = () => parserOf("tree-sitter-typescript/tree-sitter-typescript.wasm");
export const rustParser = () => parserOf("tree-sitter-rust/tree-sitter-rust.wasm");
