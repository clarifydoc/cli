# ANTLR grammars

Grammars for the `antlr` feature (`src/core/feature-flags.ts`; on by default for Lua, C and C++, and switched on by `antlr:go` and `antlr:rust` for the two that tree-sitter reads): an ANTLR4 parser reads the functions and
calls of a language the regex path otherwise reads by pattern. The parsers are generated with
[antlr-ng](https://github.com/mike-lischke/antlr-ng) for the [antlr4ng](https://github.com/mike-lischke/antlr4ng)
runtime into `src/parsers/antlr/<lang>/`, and the generated TypeScript is committed:

```bash
node scripts/generate-antlr.mjs          # every grammar here
node scripts/generate-antlr.mjs go       # one
```

Each generated file starts with its grammar's licence block, which the bundle keeps in `dist/`.

| Folder | Upstream | Licence |
|---|---|---|
| `go/` | [grammars-v4](https://github.com/antlr/grammars-v4) `golang/` at `d1689adc` (2026-10-26) | BSD (in the files) |
| `lua/` | [grammars-v4](https://github.com/antlr/grammars-v4) `lua/` at `d1689adc` (2026-10-26) | MIT (in the files) |
| `rust/` | [grammars-v4](https://github.com/antlr/grammars-v4) `rust/` at `d1689adc` (2026-10-26) | MIT (in the files) |
| `c/` | [grammars-v4](https://github.com/antlr/grammars-v4) `c/` at `d1689adc` (2026-10-26) | BSD (in the files) |
| `cpp/` | [grammars-v4](https://github.com/antlr/grammars-v4) `cpp/` at `d1689adc` (2026-10-26) | MIT (in the files) |

The target-specific base classes upstream ships for the `antlr4` JavaScript runtime
(`golang/TypeScript/GoParserBase.ts`, `lua/TypeScript/Lua*Base.ts`, `rust/Antlr4ng/Rust*Base.ts`) are ported to antlr4ng
beside the generated code. C's and C++'s (`c/Antlr4ng/C*Base.ts`, `cpp/TypeScript/CPP14ParserBase.ts`) are replaced, see below.

## Changes from upstream

Every change is marked `[ClarifyDoc …]` in the grammar, except the `@header` imports, which the upstream build inserts
per target at its `// Insert here @header` marker.

- **Go: predicates read tokens only.** Upstream's `isOperand` / `isMethodExpr` read a table of the file's import names,
  filled by parser actions. ANTLR caches predictions in a DFA shared by every parse and assumes a predicate means the
  same in each, so a file could parse with or without errors depending on the file parsed before it (5 of one large
  codebase's 3,168 files did). The table, its actions and the `methodExpr` alternative are gone. `pkg.Name` and `x.Field` both
  read as a name and a selector, and `T.Method` / `(*T).Method` are ordinary selectors.
- **Go: `eos` has no empty alternative.** The lists (statements, struct fields, interface elements, grouped
  declarations) separate their items, so the last terminator may be left out before `)` / `}` as Go allows.
  Upstream's predicate-guarded empty `eos` is invisible to SLL lookahead, so after any type a terminator could
  vanish, and prediction read whole function bodies to rule it out.
- **Go: a conversion's function or pointer type must be parenthesized** (`(func())(f)`, `(*T)(p)`), as the Go spec
  requires. `*NewCtx(app)` is then a dereferenced call, as Go reads it, and a signature's `result?` is decided by
  its next token.
- **Go: `operandName` is an identifier only**, which removes a qualified/unqualified ambiguity; type arguments may
  follow a selector (`lru.New[string, *Item](n)`).
- **Go additions:** type parameters on a method (`func (c *Ctx) JSON[T any](v T)`). `new(expr)` is read as a type or
  an expression, whichever parses, and in the base class a parenthesized type opens a conversion (`([]*T)(nil)`).
- **Go: `make(` / `new(` are token types.** Upstream-derived predicates looked back two tokens at the callee's name
  to say whether a type or an expression opens the arguments, which the shared prediction cache must not depend on.
  The reader's lexer (`GoReadLexer`, `plugins/go/antlr.ts`) retypes the `(` after such a callee as `MakeParen` /
  `NewParen` (declared in `GoLexer.g4`'s `tokens`, never matched), and `arguments` has one alternative for each.
- **Lua, lexer:** LuaJIT's integer suffixes (`0x01ULL`, `12LL`) and imaginary numbers (`12i`).
- **Lua, base class:** `IsFunctionCall` looks past the whole name path (`a.b[c].d`) for a call. Upstream looked one
  token past the first name, so `gio.File.open(p):read()` parsed as the variable `gio.File.open` and a second
  statement `(p):read()`.

- **Rust, lexer:**
  - One rule for every block comment, which may hold `*`. Upstream's `~[*]` refused a doc comment with a Markdown
    list.
  - An empty `//` or `///` line ends at its newline. Upstream's swallowed the next line.
  - One escape per backslash in strings, so `"\\"` ends where it should.
  - `c"…"` strings, tabs as whitespace, and `~` as a token.
  - SHEBANG and FLOAT_LITERAL predicates moved after their first characters. A predicate at a rule's start kept the
    lexer from caching any DFA state, at about 60 KB/s, and moving them made lexing about 230× faster.
- **Rust, parser: newer syntax.** `let … else`, let chains in `if`/`while` (`condition`, replacing `ifLetExpression`
  and the `while let` rule), `async` closures, `_ =`, `const { }`, `&raw const`/`&raw mut`, `..=x` patterns,
  associated-type bounds and where-clauses, const-generic defaults, `use<…>` capturing, `#[unsafe(…)]`, `#[doc =
  include_str!(…)]`, `$keyword` metavariables, `union` as a name, and `&&T` as a type.
- **Rust, parser: ambiguities removed.**
  - Tuple, unit and enum-variant struct expressions had exactly the shapes of calls and paths.
  - The four alternatives of `genericArgs` described the same input.
  - `foo!(…);` was a statement, an item and an expression.
  - A cast type is its own rule (`castType`), so no type is followed by `<`.
  - Block-like statements and match arms are read once: the statement-start rule `statementExpression` mirrors
    `expression` without a block-like leftmost operand, and `statementsTail`/`matchArmBody` end at one `;`/`,`.
  - A block-like statement may go on with `.`/`?` steps, as rustc allows.

  - A closure parameter is a `patternNoTopAlt` (as the Rust reference has it), so a body that looks like a pattern
    (`|b| f(b)`) is a body; `impl A + B` / `dyn A + B` come before `typeNoBounds` in `type_`; a struct literal and a
    struct pattern take `STRUCT_LBRACE` as well as `{` (the reader's lexer retypes it, see `src/parsers/AGENTS.md`).

  Upstream's parse ran at about 60 KB/s and failed on 5–30% of real files. Now SLL prediction succeeds nearly
  everywhere, and on nine real repositories only rustc's own error fixtures and unstable syntax fail.

- **C: no preprocessor.** Upstream's lexer base ran `gcc -E` on each file, and its parser base resolved a typedef name
  through a symbol table the parse filled — empty without the headers, so 90–95% of real files failed. The lexer has
  no base class; the parser's (`CParserBase.ts`) reads the names the file's first pass found used as types
  (`CTypes.ts`: its own typedefs, `T *x` and `T x,` at a declaration's start, casts, compound literals, the `_t`
  convention), fixed for the whole parse. Directives are hidden tokens, and `#if 0` / `#ifdef __cplusplus` are blanked
  before the parse.
- **C: unexpanded macros as rules.** A loop or block macro before a statement (`for_each_item(i, list) { … }`), a
  statement macro whose arguments are a declaration or a block (`VERBOSE(size_t n = 0);`, `EACH(x, { … });`), a macro
  called at file scope or as a struct member, an attribute macro among specifiers or after a declarator
  (`NO_CHECKS("x") static int f(`, `int fd UNUSED`), a macro between string literals (`"%" PRIu64`), a type as a
  macro argument (`offsetof(struct x, y)`, `const char *`) and `va_arg(ap, char *)`, empty macro arguments. A macro's
  arguments are a balanced token list. `$` in names, form feeds as whitespace, a directive's block comment running
  past its line, C23 `static_assert`.
- **C: retyped tokens.** As for C++ below, the first pass retypes what the grammar then reads by token rather than by
  predicate: a macro alone where a statement or declaration starts (`PARSER_BEGIN`, before a statement keyword, a `{`,
  a specifier or another such macro) and a macro defining a function at file scope (`MATCH_TEST(x) { … }`, `YY_DECL
  {`) as `MacroName`; a calling convention (`BOOL WINAPI f(`, `void * api_cdecl f(`, `(WINAPI *pfn)(…)`) as
  `CallingConvention`; a macro joined to string literals (`"x" QUOTE(n) VERSION "y"`) as `StringMacro`. A name alone
  matched by a rule would let prediction read a whole function as a macro followed by an old-style definition.
- **C: flatter expressions.** An assignment's left side is a conditional expression, so one token decides it (upstream
  read past the whole operand first); the ten binary-operator levels are one rule, without precedence. The same
  strings parse.

- **C: lowercase macros by position.** The first pass flags a name only a macro can be where it stands: `name(…)
  name;` where a declaration starts (`list_elm(T) link;`), a name after a declarator's `]`, after `*name`
  (`__stored_key`) or after a prototype's `)` at file scope; it retypes an all-caps name opening a body before a call
  or declaration, and reads `int (WINAPI *fn)` whatever it took the name for. The grammar takes enum items listed by
  macros (no `,` after one, an empty body, an attribute macro on an enumerator), `asm` strings joined to macros, a bare
  member macro, `__builtin_available(…)`, MSVC `__try`/`__except`/`__finally`/`__leave`, and invocations at file scope
  followed by more of them, a declaration (a `(` before any `{` — a K&R definition reaches its body first) or the end.

- **C: plain declarations and old-style definitions.** At file scope a declaration whose type is a name the file does not
  define (`CLUB home;`, `CLUB (*pick)(int);`, `CLUB (*bench[2])(int) = …`) is settled from its tokens: it reaches its `;`
  or `=` with no body on the way. An old-style definition after it (`int pick(n) int n; { … }`) is then read as one.

  Without the preprocessor 0–11% of the files of six real C repositories still fail and keep the patterns' reading.
  The reader runs at 0.8–2.9 MB/s.

- **C++: a first pass that retypes tokens.** Upstream reads C++ without knowing which names are types or templates,
  so a statement could be a declaration or an expression and `a < b` a template argument list, and left it to
  full-context prediction (0.05–0.25 MB/s, 21–52% of files failing). `cpp/CppTypes.ts` reads the file's tokens
  first: the brackets, the `>` closing a `<` after a name, `template` or `operator` (not `<<`, which is two `<`), the
  names used as types, C-style casts (a type in parentheses where an operand may start, then one) and all-caps macros
  whose arguments no expression holds. It retypes template brackets (`TemplateLess`/`TemplateGreater`), a cast's `(`
  (`CastLeftParen`) and such macros (`MacroName`), and the parser's predicates (`CPP14ParserBase.ts`) read the rest:
  a declaration statement, a user name as a type specifier, a parameter list against an initializer (`Random
  rnd(Seed())`). The statement, declaration and member decisions are settled from tokens before prediction.
- **C++: one way to each thing.** A class or enum with a body before one without, template-ids before bare names
  (SLL takes the first alternative where it cannot tell); `theTypeName` one rule; a function definition and a simple
  declaration one rule deciding after their shared specifiers (upstream read past a whole class body); the binary
  operators one flat rule; an assignment's left side a conditional expression; `Club(x)` a call, functional casts
  keyword types only, `Club{…}` a primary.
- **C++: what upstream refused.** A unary operator's operand is a cast expression (`*(Club *) p`), an abstract
  declarator may start with `[]`, a variadic `(...)` parameter list, C++17 nested namespaces, `if`/`switch` init
  statements, `if constexpr`, structured bindings, `static_assert` without a message, C++20 designated initializers
  and coroutines, `operator ""_x`, enumerators with attributes.
- **C++: unexpanded macros** as in C, plus class-head and declarator attribute macros (`class EXPORT Club`,
  `GUARDED_BY(mu)`), class-body macros (`Q_OBJECT`, `Q_PROPERTY(…)`, Qt's `signals:`/`slots`), test macros defining
  a function (`TEST(Cache, Hit) { … }`) or a block (`SECTION("x") { … }`), macros at file scope, macros listing
  enumerators, bare macros where a statement or declaration starts (retyped `MacroName`), and Qt's `emit` skipped.
  A macro rule's `;` is never optional: each takes the form with `;` or the one without, which a predicate chooses,
  since an optional `;` is also an empty statement and full-context prediction explored every reading.
- **C++: C++17 fold expressions** (`(std::cout << ... << args)`, the `(` retyped `FoldLeftParen` where `...` stands
  beside an operator), `final`/`override` as member names, template-template parameters, logical operators in the
  arguments of a qualified template (`std::enable_if<!A::value && B>`).
- **C++: C++20 and C++23**, the rules of the same directory's `CPP20Parser.g4`/`CPP23Parser.g4` ported onto this
  grammar rather than used as they are (unchanged they left 35–69% of files failing at 0.03 MB/s): concepts, requires
  clauses and expressions (a clause's constraint a conjunction of primaries, so a declaration starting with `::` after
  it is not read into it), template lambdas, `<=>`, `char8_t`, `consteval`/`constinit`, `if consteval`, `using enum`,
  module, import and export declarations (`module`/`import` stay identifiers, recognised by what follows them),
  constrained template parameters, `[[attributes]]` on parameters, call operators given template arguments, variable
  templates' members and elements (`names_v<T>.size()`). Raw strings are blanked by the reader (`R"x(…)x"` becomes
  `""` and spaces, lines kept) before lexing: their text holds anything up to the delimiter, which the lexer could
  match only with a predicate, and a lexer predicate turns off the lexer's DFA.

- **C++: C's headers.** A header is the C++ plugin's whichever language includes it; one that fails here and holds no
  C++ (`::`, `template <`, a namespace or class body) is read by C's grammar (`plugins/cpp/antlr.ts`), whose reading
  is kept when it parses. A directive's block comment may end on a later line, as in C's lexer.
- **C++: decisions settled from tokens, and order.** The `if`/`switch` init-statement decision is settled as the
  statement, declaration and member ones are: its predicate reads the token before the decision, and a DFA state
  another file had built carried its choice into the next file (forward and reverse order now read every file of
  thirteen repositories alike). A statement macro without `;` may precede a declaration's keyword.
- **C++: what the corpus asked for next.** Brace initializers holding a call are settled from tokens (the function
  definition / declarator decisions at namespace and class scope, `CPP14ParserBase.settleDefinition`: no `(` before
  the `{`, no function), function-like macros the file `#define`s are macros whatever their case, parenthesized
  declarators as parameters, init-capture packs, C++23 lambda specifiers without parameters, `using …::operator()...`,
  `::template` in a base, `decltype(x){…}`, and in the first pass: template arguments of a class head, of an alias
  and of the templates inside them may hold `&&`, `||` and `?:`; `&&` after a nested template-id is an argument's; a
  `:` outside such arguments ends them; and `/`, `%`, `|`, `^`, `}`, `operator`, `<<` and — without a comma at the
  template's depth, or after `=`/`return` — `+`/`-` may follow a template-id.

- **C++: the leftovers of the 1.613 baseline.** `override`/`final` used as names (a variable, `final.go()`) read as
  identifiers where no declarator or class head precedes them (`usedAsName`); a macro call standing for a type or a
  scope (`using R = const REMOVE_REF_(T) *;`, `IS_COPYABLE(T)::value`) has its arguments moved to the hidden channel
  by the first pass, so the grammar reads a name (a grammar alternative for it cost 7% on a C++20 library); non-type template parameters (`template <size_t N>`) never open template brackets,
  so `conditional_t < N<256, A, B>` compares; a `>=` may follow a closed template; `decltype(auto)` may follow a
  requires clause; a `static_assert` message is any constant expression; a lambda among template arguments is
  skipped whole by the scan for the closing `>`; macros standing for `try` (`CATCH_TRY {`) and `catch (…)`
  (`CatchMacro`) are retyped from the block they bracket; a bare macro ends a block (`COZ_PROGRESS }`, never an
  initializer's braces) or follows a macro called where a statement starts (`PRAGMA(push) BEGIN_NAMESPACE`); GNU
  `asm` takes qualifiers and operands the reading skips, and an all-caps call holding an asm template before a `:`
  is a statement macro; a macro standing for a template parameter may have a default (`ENABLE_IF(c) = 0`); a
  macro's block may be followed by `else`; a capitalized name in a declaration's parentheses is a type only when no
  literal is among the arguments (`Result data(Status::Won, Lazy(false))` constructs).

  On seven real C++ repositories 0–10% of files keep the patterns' reading (what is left: C++26 reflection and
  annotations, `operator()<T>` called on its own, macros standing for types), and of six C repositories' headers
  0–8%. Cold, the parse runs at 0.4–0.8 MB/s, warm about 1.2 MB/s.

The Go changes together made the parse about 12× faster cold and 14× warm on a sample of that codebase, and let SLL
prediction succeed on all but 2 of its files, with no file failing to parse.

## Measuring

`node scripts/ab-features.mjs <project> --feature antlr` analyzes a tree with and without the feature and reports every
disagreement, with examples.
