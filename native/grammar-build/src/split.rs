//! The lexer of a grammar in parts. `tree-sitter generate` writes it as one function, a `switch` over all of its states with
//! jumps between them.

/// So many states make a part.
pub const PART: usize = 128;

/// The lexers a `parser.c` can have: that of the language, and that of its keywords.
const LEXERS: [&str; 2] = ["ts_lex", "ts_lex_keywords"];

/// What `START_LEXER` is, its blanks aside. The parts have a beginning of their own that does the same.
const START_LEXER: &str = "bool result = false; bool skip = false; UNUSED bool eof = false; int32_t lookahead; goto start; next_state: \
     lexer->advance(lexer, skip); start: skip = false; lookahead = lexer->lookahead;";

/// The pragmas with which `parser.c` switches the compiler's optimizer off for a long lexer.
const PRAGMAS: [&str; 2] = ["#pragma clang optimize off\n", "#pragma GCC optimize (\"O0\")\n"];

/// The text of a `parser.c` with each lexer of more than `part` states cut into functions of `part` states, and without
/// the pragma that switches the optimizer off. `header` is its `parser.h`. A text of another shape is refused with the
/// reason, so that no lexer goes through uncut or half read.
pub fn split(parser: &str, header: &str, part: usize) -> Result<String, String> {
    let header = header.replace("\r\n", "\n");
    let mut text = parser.replace("\r\n", "\n");
    for pragma in PRAGMAS {
        text = text.replace(pragma, "\n");
    }
    if text.contains("pragma clang optimize") || text.contains("pragma GCC optimize") {
        return Err("it sets the optimizer in a way this build does not know".into());
    }
    if !text.contains("static bool ts_lex(") {
        return Err("it has no function ts_lex".into());
    }
    if macro_of(&header, "START_LEXER()").is_none_or(|own| own.replace("UNUSED ", "") != START_LEXER.replace("UNUSED ", "")) {
        return Err("START_LEXER of its parser.h is another one than this build knows".into());
    }
    for name in LEXERS {
        if text.contains(&format!("static bool {name}(")) {
            text = split_lexer(&text, name, part)?;
        }
    }
    Ok(text)
}

/// The text behind `#define <name>`, its lines joined and each run of blanks one.
fn macro_of(header: &str, name: &str) -> Option<String> {
    let (_, from) = header.split_once(&format!("#define {name}"))?;
    let mut lines = vec![];
    for line in from.lines() {
        let line = line.trim_end();
        lines.push(line.strip_suffix('\\').unwrap_or(line));
        if !line.ends_with('\\') {
            break;
        }
    }
    Some(lines.join(" ").split_whitespace().collect::<Vec<_>>().join(" "))
}

/// The one place of `wanted` in `text`.
fn only(text: &str, wanted: &str) -> Option<usize> {
    let at = text.find(wanted)?;
    (!text[at + wanted.len()..].contains(wanted)).then_some(at)
}

fn split_lexer(text: &str, name: &str, part: usize) -> Result<String, String> {
    let head = format!("static bool {name}(TSLexer *lexer, TSStateId state) {{\n  START_LEXER();\n  eof = lexer->eof(lexer);\n  switch (state) {{\n");
    const TAIL: &str = "    default:\n      return false;\n  }\n}\n";
    let from = only(text, &head).ok_or_else(|| format!("the function {name} does not begin as expected"))?;
    let body = &text[from + head.len()..];
    let end = body.find(TAIL).ok_or_else(|| format!("the function {name} does not end as expected"))?;
    let (states, rest) = (&body[..end], &body[end + TAIL.len()..]);
    let starts = starts_of(states).map_err(|reason| format!("the function {name} {reason}"))?;
    if starts.len() <= part {
        return Ok(text.to_string());
    }

    let mut out = String::with_capacity(text.len() + (1 << 16));
    out.push_str(&text[..from]);
    // A part says what the lexer says, or that it goes on in a state of another part, and whether a token is accepted.
    out.push_str(&format!("#define {name}_ON 0x40000000u\n#define {name}_ACCEPTED 0x20000000u\n"));
    let mut pieces = vec![];
    for (number, first) in (0..starts.len()).step_by(part).enumerate() {
        let stop = starts.get(first + part).copied().unwrap_or(states.len());
        let piece = &states[starts[first]..stop];
        out.push_str(&format!(
            "static __attribute__((noinline)) uint32_t {name}_{number}(TSLexer *lexer, uint32_t state, bool result) {{
  bool skip = false;
  UNUSED bool eof = false;
  int32_t lookahead;
  goto start;
  next_state:
  lexer->advance(lexer, skip);
  if (state - {first}u >= {part}u) return {name}_ON | (result ? {name}_ACCEPTED : 0) | state;
  start:
  skip = false;
  lookahead = lexer->lookahead;
  eof = lexer->eof(lexer);
  switch (state) {{
{piece}{TAIL}"
        ));
        pieces.push(piece);
    }
    if pieces.concat() != states {
        return Err(format!("the parts of {name} are not the whole of it"));
    }
    out.push_str(&format!(
        "static bool {name}(TSLexer *lexer, TSStateId from) {{
  uint32_t state = from;
  bool result = false;
  for (;;) {{
    uint32_t said;
    switch (state / {part}) {{
"
    ));
    for number in 0..pieces.len() {
        out.push_str(&format!("      case {number}: said = {name}_{number}(lexer, state, result); break;\n"));
    }
    out.push_str(&format!(
        "      default: return false;
    }}
    if (!(said & {name}_ON)) return said;
    result = (said & {name}_ACCEPTED) != 0;
    state = said & 0xffff;
  }}
}}
"
    ));
    out.push_str(rest);
    Ok(out)
}

/// Where each state begins. They are numbered from 0 on, with none left out and none twice, and each ends by itself.
fn starts_of(states: &str) -> Result<Vec<usize>, String> {
    let mut starts = vec![];
    let mut ended = true;
    let mut at = 0;
    for line in states.split_inclusive('\n') {
        if line.starts_with("    case ") {
            if line != format!("    case {}:\n", starts.len()) {
                return Err(format!("has {} where state {} is expected", line.trim(), starts.len()));
            }
            if !ended {
                return Err(format!("runs from state {} into the next", starts.len() - 1));
            }
            starts.push(at);
        } else if !line.starts_with("      ") {
            return Err(format!("has the line {:?} outside of a state", line.trim_end()));
        }
        ended = line == "      END_STATE();\n";
        at += line.len();
    }
    // The states of a part are told by the first bits of a number of 16.
    if starts.is_empty() || starts.len() > 0x1_0000 || !ended {
        return Err("has no states that end by themselves".into());
    }
    Ok(starts)
}
