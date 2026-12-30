use std::path::{Path, PathBuf};
use std::process::Command;

use crate::{c_sources, split, PART};

const HEADER: &str = r#"#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#define UNUSED __attribute__((unused))
typedef uint16_t TSStateId;
typedef struct TSLexer { int32_t lookahead; uint16_t result_symbol; void (*advance)(struct TSLexer *, bool); void (*mark_end)(struct TSLexer *); bool (*eof)(const struct TSLexer *); } TSLexer;

#define START_LEXER()           \
  bool result = false;          \
  bool skip = false;            \
  UNUSED                        \
  bool eof = false;             \
  int32_t lookahead;            \
  goto start;                   \
  next_state:                   \
  lexer->advance(lexer, skip);  \
  start:                        \
  skip = false;                 \
  lookahead = lexer->lookahead;

#define ADVANCE(state_value) { state = state_value; goto next_state; }
#define ADVANCE_MAP(...) { static const uint16_t map[] = { __VA_ARGS__ }; for (uint32_t i = 0; i < sizeof(map) / sizeof(map[0]); i += 2) { if (map[i] == lookahead) { state = map[i + 1]; goto next_state; } } }
#define SKIP(state_value) { skip = true; state = state_value; goto next_state; }
#define ACCEPT_TOKEN(symbol_value) result = true; lexer->result_symbol = symbol_value; lexer->mark_end(lexer);
#define END_STATE() return result;
"#;

/// A lexer of seven states that go to and fro: goals (`g12`), clubs (`gab`), the end, blanks that are skipped.
const PARSER: &str = r#"#include "parser.h"

#ifdef _MSC_VER
#pragma optimize("", off)
#elif defined(__clang__)
#pragma clang optimize off
#elif defined(__GNUC__)
#pragma GCC optimize ("O0")
#endif

static bool ts_lex(TSLexer *lexer, TSStateId state) {
  START_LEXER();
  eof = lexer->eof(lexer);
  switch (state) {
    case 0:
      if (eof) ADVANCE(6);
      ADVANCE_MAP(
        'g', 3,
        '1', 5,
      );
      if (lookahead == ' ') SKIP(1);
      END_STATE();
    case 1:
      if (eof) ADVANCE(6);
      if (lookahead == ' ') SKIP(1);
      if (lookahead == 'a') ADVANCE(4);
      if (lookahead == 'g') SKIP(0);
      END_STATE();
    case 2:
      ACCEPT_TOKEN(1);
      if (lookahead == '1' ||
          lookahead == 'a') ADVANCE(5);
      END_STATE();
    case 3:
      if (lookahead == '1') ADVANCE(2);
      if (lookahead == 'a') ADVANCE(4);
      END_STATE();
    case 4:
      ACCEPT_TOKEN(2);
      if (lookahead == 'g') ADVANCE(3);
      if (lookahead == ' ') ADVANCE(0);
      END_STATE();
    case 5:
      ACCEPT_TOKEN(3);
      if (lookahead == '1') ADVANCE(5);
      if (lookahead == 'g') ADVANCE(2);
      END_STATE();
    case 6:
      ACCEPT_TOKEN(4);
      END_STATE();
    default:
      return false;
  }
}

static const uint16_t players = 11;
"#;

/// Reads every text of up to seven characters from every state with both lexers, and one state too many.
const DRIVER: &str = r#"
static const char *text;
static int at, end;
static void step(TSLexer *lexer, bool skip) { if (text[at]) at++; lexer->lookahead = (unsigned char)text[at]; if (skip) end = -at; }
static void mark(TSLexer *lexer) { (void)lexer; end = at; }
static bool over(const TSLexer *lexer) { (void)lexer; return !text[at]; }
static uint64_t read_with(bool (*lex)(TSLexer *, TSStateId), TSStateId state) {
  at = 0; end = 99;
  TSLexer lexer = { (unsigned char)text[0], 0, step, mark, over };
  uint64_t said = lex(&lexer, state);
  return said << 48 | (uint64_t)lexer.result_symbol << 32 | (uint64_t)(uint16_t)end << 16 | (uint64_t)at;
}
int main(void) {
  static const char signs[] = "ga1 ";
  char buffer[8];
  for (int length = 0; length < 8; length++)
    for (int number = 0; number < 1 << (2 * length); number++) {
      memset(buffer, 0, sizeof buffer);
      for (int k = 0; k < length; k++) buffer[k] = signs[number >> (2 * k) & 3];
      text = buffer;
      for (TSStateId state = 0; state < 8; state++) if (read_with(whole, state) != read_with(ts_lex, state)) return 3;
    }
  return 0;
}
"#;

/// Whether the lexer of `parser` reads every text as the one of `PARSER` does.
fn reads_the_same(name: &str, parser: &str) -> bool {
    // Beside the test itself, in cargo's own folder.
    let folder = std::env::current_exe().unwrap().with_file_name("grammar-build-lexers").join(name);
    std::fs::create_dir_all(&folder).unwrap();
    let program = folder.join("lexers");
    std::fs::write(folder.join("parser.h"), format!("#ifndef PARSER\n#define PARSER\n{HEADER}#endif\n")).unwrap();
    let whole = PARSER.replace("ts_lex", "whole").replace("players", "others").replace("optimize", "message").replace("#pragma", "//");
    std::fs::write(folder.join("lexers.c"), format!("{whole}{parser}{DRIVER}")).unwrap();
    let compiler = std::env::var("CC").unwrap_or_else(|_| "cc".into());
    let built = Command::new(compiler).current_dir(&folder).args(["-std=c11", "-w", "-O1", "lexers.c", "-o"]).arg(&program).status().unwrap();
    assert!(built.success(), "the lexers are not compiled");
    let ran = Command::new(&program).status().unwrap();
    assert!(matches!(ran.code(), Some(0 | 3)), "the lexers did not end");
    ran.success()
}

#[test]
fn a_lexer_in_parts_reads_what_the_whole_one_reads() {
    for part in 1..7 {
        let cut = split(PARSER, HEADER, part).unwrap();
        assert_eq!(cut.matches("__attribute__((noinline))").count(), 7usize.div_ceil(part));
        assert!(cut.ends_with("static const uint16_t players = 11;\n"));
        assert!(reads_the_same(&format!("parts-{part}"), &cut), "{part} states in a part");
    }
    assert_eq!(split(PARSER, HEADER, 3), split(PARSER, HEADER, 3));
}

#[test]
fn a_part_with_another_state_reads_something_else() {
    let cut = split(PARSER, HEADER, 3).unwrap();
    // The last state of one part goes without its token, and a part takes the state of its neighbour.
    assert!(!reads_the_same("token", &cut.replace("ACCEPT_TOKEN(4);", "")));
    assert!(!reads_the_same("bound", &cut.replace("state - 0u >= 3u", "state - 0u >= 4u")));
}

#[test]
fn a_short_lexer_stays_whole_and_loses_the_pragma_alone() {
    let cut = split(PARSER, HEADER, 7).unwrap();
    assert_eq!(cut, PARSER.replace("#pragma clang optimize off", "").replace("#pragma GCC optimize (\"O0\")", ""));
}

#[test]
fn a_text_of_another_shape_is_refused() {
    let refused = |parser: String| split(&parser, HEADER, 3).unwrap_err();
    assert_eq!(refused(PARSER.replace("case 3:", "case 4:")), "the function ts_lex has case 4: where state 3 is expected");
    let (from, to) = (PARSER.find("    case 3:").unwrap(), PARSER.find("    case 4:").unwrap());
    assert_eq!(refused(format!("{}{}", &PARSER[..from], &PARSER[to..])), "the function ts_lex has case 4: where state 3 is expected");
    assert_eq!(refused(format!("{}{}", &PARSER[..to], &PARSER[from..])), "the function ts_lex has case 3: where state 4 is expected");
    assert_eq!(
        refused(PARSER.replace("      if (lookahead == 'a') ADVANCE(4);\n      END_STATE();\n", "")),
        "the function ts_lex runs from state 3 into the next"
    );
    assert_eq!(refused(PARSER.replace("ts_lex(", "lex(")), "it has no function ts_lex");
    assert_eq!(refused(PARSER.replace("switch (state)", "switch (state + 1)")), "the function ts_lex does not begin as expected");
    assert_eq!(refused(PARSER.replace("optimize off", "optimize on")), "it sets the optimizer in a way this build does not know");
    assert_eq!(
        split(PARSER, &HEADER.replace("bool skip = false;", "bool skip = true;"), 3).unwrap_err(),
        "START_LEXER of its parser.h is another one than this build knows"
    );
}

/// The folders under `folder` that hold a `parser.c`.
fn parsers(folder: &Path, found: &mut Vec<PathBuf>, depth: usize) {
    if folder.join("parser.c").exists() {
        found.push(folder.to_path_buf());
        return;
    }
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        if depth > 0 && entry.file_name() != "node_modules" && entry.path().is_dir() {
            parsers(&entry.path(), found, depth - 1);
        }
    }
}

#[test]
fn every_grammar_of_the_packages_has_the_shape() {
    let packages = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../node_modules");
    let mut found = vec![];
    for package in std::fs::read_dir(packages).unwrap().flatten() {
        if package.file_name().to_string_lossy().starts_with("tree-sitter-") {
            parsers(&package.path(), &mut found, 2);
        }
    }
    assert!(found.len() > 10, "{found:?}");
    for folder in found {
        let [parser, header] = ["parser.c", "tree_sitter/parser.h"].map(|name| std::fs::read_to_string(folder.join(name)).unwrap());
        let cut = split(&parser, &header, PART).unwrap_or_else(|reason| panic!("{}: {reason}", folder.display()));
        assert!(!cut.contains("optimize off"));
    }
}

#[test]
fn a_manifest_names_one_folder() {
    assert_eq!(c_sources("[package.metadata]\nc-sources = [\"../club/src\"]\n"), Some("../club/src"));
    assert_eq!(c_sources("[package.metadata]\nc-sources = [\"../club/src\", \"../kit/src\"]\n"), None);
    assert_eq!(c_sources("[package]\n"), None);
}
