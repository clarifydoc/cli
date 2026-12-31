import { tmpdir } from "node:os";
import { join } from "node:path";
import { getLanguageForFile } from "../parsers/language-map.js";
import { DOCUMENT_CASES } from "./file-reader-documents-testkit.js";
import { flagsOf } from "./file-flags.js";
import * as regexFile from "./regex-file.js";
import type { RegexFile } from "./regex-file.js";

/**
 * Files with the shapes that the readers of their languages know, for the tests that compare the two readers of a file: name → text.
 * The ending of a name says the language.
 */
export const READER_CASES: Record<string, string> = {
  "garage/imports.scss": [
    '@use "sass:math";', '@use "../theme/_colors.scss" as c;', "@use 'kit' as *;", '@use "~@pitch/lines" as l;', '@forward "goal" as goal-*;', '@use "vue";', '@import "a", "b";', '@import url("x.css");',
    '@import "http://club.example/x.css";', '@import "~@league/kit/lap";', '@import "~vue/kit";', '  @import "nested";', '@use "~";', '@import "é/漢";', "@import 'a\"b';", '@use "h" with (', "  $i: 1", ");", "",
  ].join("\n"),
  "garage/imports.sass": '@import club\n@import ./kit/_away.sass\n@use ~kit/lap\n@forward ../goal  \n@import a, b\n@use "x" as y\n\t@import tabbed\n@import kit.css\n@use sass:math\n',
  "garage/imports.less": '@import "a";\n@import (reference, optional) \'b.less\';\n@import (css, less) url(x);\n@import (inline)"d.css";\n@import "~@pitch/g.less";\n@import "@{pitch}/g";\n',
  // A NUL that a separator could be taken for: in an import that is rewritten, in one that is not, and in the text.
  "garage/nul.scss": '@import "~@pitch/x\x001\x00away";\n@import "club";\n@import "~@pitch/y\x00";\n@import "a\x00b";\n@mixin park($a: "\x00") { b: "\x00"; }\n',
  "garage/params.scss": [
    "@mixin a() {}", "@mixin c($a, $b: 1px, $c: rgba(0, 0, 0, .5), $d...) { x: $a; }", "@mixin d(", "  $a,", "  $b: (x: 1, y: 2),", '  $c: "a, b"', ") {", "  x: $a;", "}", "@function e($a:1,$b : 2 , $c:) { @return $a }",
    "@mixin f($a: [1, 2], $b: 'it\"s, x', $c) { }", "@mixin g($é, $a: \"𝒳\") {}", "@mixin h($a: { b }, $c) { d: e }", "@mixin j($a < 1, $b) { }", '@mixin n($a: ")", $b) { c: d }', "@mixin i($i) { }", `@mixin twelve(${"\n$a,".repeat(11)}\n$b) { }`,
  ].join("\n"),
  "garage/params.less": ".a(@x; @y: 1, 2) { b: c }\n.b(@x, @y: 3) { b: c }\n.d(@x;) { b: c }\n.f(@a: ~\"x;y\"; @b) { c: d }\n.h(@a) when (default()) and (@a > 1) { c: d }\n.i(@a) !important { c: d }\n#j(@a) { c: d }\n.n(@a)\n{ c: d }\n.if() { .x; }\n",
  "garage/bodies.scss": [
    "@mixin a { b: goal(1) }", "@mixin b", "{", "  c: goal(2);", "}", "@mixin d;", "@mixin e", "", "/* note */", "  {", " f: lap(1);", " }", "@function f($a) { @if $a { @return kit($a); } @else { @return 1; } }", "@mixin h", "club { }", "@mixin i", ".club { }",
    "@mixin j with", "club { a: b }", "@mixin k,", "#if x", " l: goal(1)", "#endif", "m", '@mixin o { p: "}" ; q: goal(1) }', "@function l($x) => goal($x)", "@function m = fn goal(1)", "r: goal(4) }", `@mixin open {${"\n  a: goal(1);".repeat(50)}`, "@include after;",
  ].join("\n"),
  "garage/nested.scss": "@mixin a {\n  @mixin b {\n    @include c;\n  }\n  @include d;\n}\n@include e;\n@mixin a { @include f; }\n",
  "garage/calls.scss": [
    ".a { @include b; @include c.d; @include  e ($x); @include f-g($h: 1) { i: j }; }", ".k { width: calc(1px + lap(2)); height: math.div(1, 2); x: c.lap(1); y: C.lap(2); z: RGBA(1); v: -lap(3); u: $lap(4); q: a.b.lap(8); n: lap (11); m: var(--lap(12)); }",
    ".b { a: Kit.map(1); b: kit.map(2); c: map(3); d: KIT.push(1); e: None.map(1); f: Kit.map(9); g: Club.new(1); }", ".c { a: if(1); b: IF(2); c: x.if(3); d: return(1); }", "@include if;", "@mixin for { a: b }", ".é { a: élap(1); b: goal-é(2); 𝒳: lap(3) }",
    ...Array.from({ length: 20 }, (_, i) => `@include kit-${i};`), "@include kit-3; @include kit-18;",
  ].join("\n"),
  "garage/strings.scss": [
    ".a { b: \"goal(1)\"; c: 'goal(2)' lap(1); d: \"a#{lap2(1)}b\"; e: \"${lap3(1)}\"; f: \"\\(lap4(1))\"; g: \"x\\\"goal(3)\" lap5(1); h: don't lap6(1);", ' i: "open lap7(1); // goal(4)', " j: url(//x) lap8(1);", " k: `goal(5)` lap9(1); // lap(10)",
    ' l: $"{goal(1)}{{lap(1)}} x"; m: $@"{kit(1)}"; n: @"{kit3(1)}";', "// @include a;", "/* @include b;", "@include c;", "*/", "}", "@mixin g {", "  // @include h;", "  @include j; // @include k;", "}",
  ].join("\n"),
  "garage/calls.sass": "=button($c, $d: 1)\n  color: $c\n  +goal(1)\n  @include lap\n  + spaced\n  a + b(1)\n#header\n  +home.kit\n.a\n  +after\n@mixin b\n\n  +c\n\n@function d($x)\n  @return e($x) + f.g(1)\n=h\n  #i\n    +k\n\t=l\n\t +m\n\n",
  "garage/calls.less": ".a { .b; }\n.c;\n.d();\n.e(1, 2);\n#ns > .f();\n#ns.g();\n#ns .h;\n.i !important;\n  .k ( @a ) ;\n.l(\n1);\n.m:hover;\n.u(@v) {\n  .w;\n  .x() !important;\n}\n.é;\n.Kit.map();\n.if;\n.club.if();\n",
  "garage/complexity.scss": [
    "@mixin a($x) {", "  @if $x == 1 and $y or not $z { a: b }", "  @else if $x { c: d }", "  @for $i from 1 through 3 { a: b }", "  @while $i > 0 { a: b }", "  a: x && y || z ? 1 : 2;", "  end if", "  END  While x", "  end-if for", '  "if and or"; // if if', "  `if` if", "}",
    "@mixin b { @if a { b: c } }",
  ].join("\n"),
  "garage/line-ends.scss": '@use "kit";\r\n@mixin a(\r\n  $b,\r\n  $c\r\n) {\r\n  @include d;\r\n}\r@mixin e {\r  @include f;\r}\n\r@include g;\r\n',
  "garage/spaces.scss": "\ufeff@mixin a {\u2028  @include b;\u2029}\n@mixin\u00a0c\u3000($d) { @include\u2003e; }\n\u000b@mixin f { }\n\u0085@mixin g { }\n",
  "garage/long.scss": `.a { ${"b: goal(1); ".repeat(900)} }\n@mixin ${"kit-".repeat(300)}($b) { @include ${"c-".repeat(500)}; }\n.b { c: ${"lap(".repeat(200)}1 }`,
  "garage/empty.scss": "",
  "garage/blank.sass": " \n\t\n\n",
  "garage/generated.less": "/*! Kit UI v1.2.3 | MIT License */\n// Code generated by kit. DO NOT EDIT.\n.a(@b) { }\n",
  "garage/secret.scss": "$api_key: 'Zx81kPq0vLw3TnB7';\n// TODO: tidy the pitch\n.a { width: expression(eval(1)); }\n",
  "drills/secret.scss": "$api_key: 'Zx81kPq0vLw3TnB7';\n// TODO: tidy the pitch\n",
  "garage/types.graphql": [
    '"""', "type Away { club: Club }", '"""', "# A club", "", "", "# of the league", "type Club implements Named & Kit @key(fields: \"id\") {", "  id: ID!", '  """🏆 its name: String"""', "  name: String! # as it is said", "  players(first: Int = 10, of: [Foot!]! = [LEFT], é: Int): [Player!]!",
    "  coach: Coach @deprecated", "  best: Player", "  rival: Club", "  grid: [[Player!]]", "  code: Vec2", "  size: Int = 4", '  "said" age: Int', "  lost: [ ]", "  $odd: Int", "}", "interface Named { name: String }", "interface Coach {", "\tname : [String ! ]", "} type Hidden { a: B }", "input Lap {", "  time: Float!, day: Date", "  of: Lap", "  by: Player = { a: 1 }", "}", "enum Foot {", "  LEFT", "  right: Player", "}",
    "scalar Date @specifiedBy(url: \"x{\")", "union Any = Club | Player", "type Player", "{", "  id: ID", "}", "extend type Player { shirt: Int }", "extend  type  Player  @auth{", "  club: Club", "}", "  type Late {", "    a: { b: Club }", "    c: Club }", "typeOf Club {", "type Open {", "  a: Club",
  ].join("\n"),
  "garage/routes.graphqls": [
    "type Query @auth(requires: COACH) {", "  club(id: ID!, of: Filter = { a: 1, b: [2] }): Club @hasRole(roles: [\"coach\", REFEREE])   @cacheControl(maxAge: 5)", "  clubs(", "    # how many", "    first: Int", "    after: String", "  ): [Club!]! @deprecated(reason: \"no", "  kits: [Kit] @public @deprecated(reason: \"use (club)\")", "  score(a: Int, b: Int,): Int @rateLimit(limit: 5) @access",
    "  hidden: Int @hasPermission(any: [\"read\", \"write\"], role: \"\") @deprecatedOn(day: 1)", "  open: Boolean @roles @role() @role( ) @guard(COACH) @authorize(policy: \"a,b\", (c))", "  subscription: Int", "}", "extend type Mutation {", "  sign(player: PlayerInput!): Player @isAuthenticated @validate(min: 1)", "  drop : Int", "}", "type Subscription { goal: Goal }", "interface Query {", "  away: Int @skipAuth", "}", "schema { query: Query }", "",
  ].join("\r\n"),
  "garage/documents.gql": [
    "query Squad($id: ID!, $of: Filter = { a: 1 }) @live {", "  first: club(id: $id) { name players { name } }", "  second : club { id }", "  ...Kit", "  score @include(if: $yes)", "}", "fragment Kit on Club { colour }", "é mutation { sign(player: { name: \"a\" }) { id } }  subscription Goal{ goal }", '"""🏆é""" query { late }', "{ shorthand }",
    "queryClub { no }", "xquery { no }", "query # {", "{ behind }", `query ${"a".repeat(393)}{ near }`, `query ${"a".repeat(394)}{ far }`, "}} mutation M { a1: b2 _c 3d é9e }", "query Twice { a } query Again { b", "  c }", "query Open { d { e }", " f ",
  ].join("\n"),
  "garage/comments.graphql": "\n\n  # one\n\t\n# two\r\r# three\u2028# four\n# five # six\ntype Club {# seven\n  a: Int # eight\n\n\n  # nine: Int\n  b: Int\n}\n\"\"\"\n# in\n\"\"\" type Kit { c: Int }\n\"\"\"\"\n# open\ntype Lap { d: Int }\n#",
  "garage/columns.graphql": "type Club {\n  hidden: Kit\n  visible: [Kit!]!\n  table: Int\n  fillable(first: Int): String @auth\n  withCount: Int\n  tables: Int\n}\ninput Kit {\n  attributes: Club\n  colour: String!\n}\ntype Query {\n  hidden: Club\n}\n",
  "garage/secret.graphql": "# TODO: tidy the pitch\ntype Club {\n  api_key: String = 'Zx81kPq0vLw3TnB7'\n}\n",
  "garage/long.graphql": `type Club {\n${"  a: Int\n".repeat(3000)}}\n${"query { a }\n".repeat(500)}type Lap { ${"b: [Club!]! ".repeat(9000)}}\n`,
  "garage/quotes.graphql": [
    '"""', 'Written as \\""" once', '"""', "type Club { id: ID }", '# a """ in a comment', "type Kit { size: Int }", 'type Query { club: Club @deprecated(reason: "\\"""") kit: Kit }',
    '"""', 'say \\""" and type Ghost { id: ID }', '"""', 'type Cup { "a \\"\\"\\" b" id: ID }', "directive @interface on OBJECT", "directive @type(of: Int) on OBJECT", "type Coach implements Named", "schema { query: Root }",
    "type Fan implements Named & Dated", "extend type Coach { age: Int }", 'query Squad { club }', "",
  ].join("\n"),
  "garage/empty.graphql": "",
  "drills/kit.graphql": "type Query { club: Club }\ntype Query {\n  club: Club\n}\ntype Club {\n  id: ID\n}\n",
  ...DOCUMENT_CASES,
};

/** A file as the unit takes it, of a project that calls `a/pitch` `@pitch` and has declared `drills` test code. */
export const readerFile = (path: string, source: string, json?: RegexFile["json"]): RegexFile => ({
  source,
  relativePath: path,
  absolutePath: join(tmpdir(), "clarifydoc-league", path),
  projectRoot: join(tmpdir(), "clarifydoc-league"),
  tsconfigAliases: new Map([["@pitch/*", [join(tmpdir(), "clarifydoc-league/a/pitch/*")]]]),
  language: getLanguageForFile(path)!,
  projectId: "root",
  testDirectories: ["drills"],
  ...(json && { json }),
});

/** Reads a file with the engine the run asks for, in TypeScript by the patterns of its language. A warning is an error where none is expected. */
export const readByPatterns = (
  file: RegexFile,
  warn: (message: string) => void = (message) => { throw new Error(message); },
  bytes?: Uint8Array,
  { readEither, readWithPatterns }: typeof regexFile = regexFile,
): ReturnType<typeof regexFile.readEither> =>
  readEither(file, bytes, () => readWithPatterns(file, null, () => flagsOf(file.source, file.language), async () => ({})), warn);
