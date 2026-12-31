#!/usr/bin/env node
// Source patches a grammar package needs before its wasm is built, applied by
// setup-grammars.mjs and build-grammar-copies.mjs (to a copy) and by the root Dockerfile's grammar stage:
//
//   node scripts/grammar-patches.mjs <package> <dir>     # patches <dir> in place
//
// Each patch fails loudly when the source no longer looks as it expects, so an
// upgrade of the package cannot silently build an unpatched grammar.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Swift's external scanner, made loadable by web-tree-sitter: it reports running out of memory through
 * `fprintf(stderr)` + `exit`, which a Wasm parser cannot link, and an empty `deserialize` — how each parse
 * starts — leaves the previous parse's raw-string state in place. (Before 0.7.4 it also allocated its state
 * with `calloc(0, …)`, so in Wasm every parse after the first read a corrupted scanner.)
 */
export function patchSwiftScanner(source) {
  const patched = source
    .replace(/if \(!payload\) \{\s*fprintf\(stderr,[^;]*;\s*exit\(1\);\s*\}/, "if (!payload) {\n        return NULL;\n    }")
    .replace(/(\n\s*)if \(length < 4\) \{\s*return;\s*\}/, "$1if (length < 4) {$1    ((struct ScannerState *)payload)->ongoing_raw_str_hash_count = 0;$1    return;$1}");
  if (/\b(fprintf|exit)\(/.test(patched) || !patched.includes("ongoing_raw_str_hash_count = 0;\n        return;")) {
    throw new Error("tree-sitter-swift's scanner changed — update patchSwiftScanner in scripts/grammar-patches.mjs");
  }
  return patched;
}

/** Throws unless each part that `patch` replaces stands once in the grammar of `pkg`. */
function expectOnce(source, parts, pkg, patch) {
  if (parts.every((part) => source.split(part).length === 2)) return;
  throw new Error(`${pkg}'s grammar changed — update ${patch.name} in scripts/grammar-patches.mjs`);
}

/**
 * Go's grammar with the `new(<value>)` of Go 1.26: npm's reads the first argument of `new` as a type and gives an error
 * for `new(7)` or `new(club.Find(3))`. An argument that reads as both (`new(club)`) stays the type it was: the weight is
 * below every other one of the grammar, a type name's own -1 included.
 */
export function patchGoNew(source) {
  const call = "        field('arguments', alias($.special_argument_list, $.argument_list)),\n      ),\n";
  const list = "    argument_list: $ => seq(\n";
  expectOnce(source, [call, list], "tree-sitter-go", patchGoNew);
  const newCall = "      seq(\n        field('function', alias('new', $.identifier)),\n        field('arguments', alias($.value_argument_list, $.argument_list)),\n      ),\n";
  const values = "    value_argument_list: $ => prec.dynamic(-10, seq(\n      '(',\n      $._expression,\n      repeat(seq(',', $._expression)),\n      optional(','),\n      ')',\n    )),\n\n";
  return source.replace(call, () => call + newCall).replace(list, () => values + list);
}

/**
 * Go's grammar with a method that has type parameters of its own, `func (c *Club) Pick[T any](from []T) T`: npm's gives an
 * error for the list behind the name. The field is the one of a function. A function literal whose result is a generic
 * type (`func(c Club) List[A, B] { … }`) starts with the same words, so both readings stay open until the list decides.
 */
export function patchGoGenericMethod(source) {
  const head = "      field('receiver', $.parameter_list),\n      field('name', $._field_identifier),\n";
  const conflict = "    [$.type_parameter_declaration, $._expression],\n";
  expectOnce(source, [head, conflict], "tree-sitter-go", patchGoGenericMethod);
  return source
    .replace(head, () => `${head}      field('type_parameters', optional($.type_parameter_list)),\n`)
    .replace(conflict, () => `${conflict}    [$.type_parameter_declaration, $._simple_type],\n`);
}

/**
 * Rust's grammar with the foreign block of Rust 2024, `unsafe extern "C" { pub safe fn whistle(); unsafe static mut GOALS: u8; }`:
 * npm's gives an error for `unsafe` before the block. The tree is the one of a plain `extern "C" { … }`, with an `unsafe`
 * in front, and a `safe` stands where an `unsafe` of a function does. `safe` is a word of its own inside such a block
 * only, and a name everywhere else.
 */
export function patchRustUnsafeExtern(source) {
  const block = "    foreign_mod_item: $ => seq(\n      optional($.visibility_modifier),\n      $.extern_modifier,\n      choice(\n        ';',\n        field('body', $.declaration_list),\n      ),\n    ),\n";
  const conflict = "    [$.visibility_modifier],\n";
  expectOnce(source, [block, conflict], "tree-sitter-rust", patchRustUnsafeExtern);
  const rules = `    foreign_mod_item: $ => seq(
      optional($.visibility_modifier),
      choice(
        seq($.extern_modifier, choice(';', field('body', $.declaration_list))),
        seq('unsafe', $.extern_modifier, field('body', alias($.unsafe_foreign_list, $.declaration_list))),
      ),
    ),

    unsafe_foreign_list: $ => seq(
      '{',
      repeat(choice(
        $._declaration_statement,
        alias($.safe_function_signature, $.function_signature_item),
        alias($.qualified_static, $.static_item),
      )),
      '}',
    ),

    safe_modifier: _ => 'safe',

    safe_function_signature: $ => seq(
      optional($.visibility_modifier),
      alias($.safe_modifier, $.function_modifiers),
      'fn',
      field('name', choice($.identifier, $.metavariable)),
      field('type_parameters', optional($.type_parameters)),
      field('parameters', $.parameters),
      optional(seq('->', field('return_type', $._type))),
      optional($.where_clause),
      ';',
    ),

    qualified_static: $ => seq(
      optional($.visibility_modifier),
      choice('safe', 'unsafe'),
      'static',
      optional($.mutable_specifier),
      field('name', $.identifier),
      ':',
      field('type', $._type),
      ';',
    ),
`;
  return source.replace(block, () => rules).replace(conflict, () => `${conflict}    // \`unsafe extern "C"\` begins a function and a foreign block.\n    [$.function_modifiers, $.foreign_mod_item],\n`);
}

/** Per package: the file to rewrite, relative to the package root, and how. */
export const GRAMMAR_PATCHES = {
  "tree-sitter-swift": { "src/scanner.c": patchSwiftScanner },
  "tree-sitter-go": { "grammar.js": (source) => patchGoGenericMethod(patchGoNew(source)) },
  "tree-sitter-rust": { "grammar.js": patchRustUnsafeExtern },
};

/** Rewrites `dir`'s files as `pkg`'s patches say; a package with none is left alone. */
export function applyGrammarPatches(pkg, dir) {
  for (const [file, rewrite] of Object.entries(GRAMMAR_PATCHES[pkg] ?? {})) {
    writeFileSync(join(dir, file), rewrite(readFileSync(join(dir, file), "utf8")));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [pkg, dir] = process.argv.slice(2);
  if (!pkg || !dir) {
    console.error("usage: node scripts/grammar-patches.mjs <package> <dir>");
    process.exit(1);
  }
  applyGrammarPatches(pkg, dir);
}
