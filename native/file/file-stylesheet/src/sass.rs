//! SCSS and the indented syntax of Sass.

use std::borrow::Cow;

use file_core::{brace_end, has, indent_end, CallPattern, Calls, ImportPattern, Line, Pattern, Spec};
use js_regex::{js_regex, Match};
use model::is_word_byte;

use crate::builtins::{is_builtin, is_module};
use crate::values::{param, source};

// port: src/extractors/plugins/stylesheet/index.ts#scssSpec@b9d2433be9f4
pub const SCSS: Spec = Spec {
    functions: &[Pattern { starts: b"@", pattern: || js_regex!(r"^\s*@(?:mixin|function)\s+([\w-]+)") }],
    imports: &[USE, IMPORT],
    calls: &[
        CallPattern {
            may_be_in: |line| line.has(has::AT),
            read: |line, code, calls| each_include(line, code, js_regex!(r"@include\s+((?:[\w-]+\.)?[\w-]+)", "g"), calls),
        },
        FUNCTION_CALL,
    ],
    end_line: brace_end,
    param,
    after_functions: None,
};

/// `=button($c)` is a mixin and `+button` its call.
// port: src/extractors/plugins/stylesheet/index.ts#SASS_MIXIN@880b206a85b1
// port: src/extractors/plugins/stylesheet/index.ts#sassSpec@1933d7823550
// port: src/extractors/plugins/stylesheet/index.ts#sassBlockEnds@7607ac70f18b
pub const SASS: Spec = Spec {
    functions: &[Pattern { starts: b"@=", pattern: || js_regex!(r"^\s*(?:@mixin\s+|@function\s+|=)([\w-]+)") }],
    imports: &[USE, IMPORT, BARE_IMPORT],
    calls: &[
        CallPattern {
            may_be_in: |line| line.has(has::AT) || line.first() == b'+',
            read: |line, code, calls| each_include(line, code, js_regex!(r"(?:@include\s+|^\s*\+)((?:[\w-]+\.)?[\w-]+)", "g"), calls),
        },
        FUNCTION_CALL,
    ],
    end_line: indent_end,
    param,
    after_functions: None,
};

// port: src/extractors/plugins/stylesheet/index.ts#SASS_IMPORTS@c69ba6ae6ff5
const USE: ImportPattern = ImportPattern {
    pattern: Pattern { starts: b"@", pattern: || js_regex!(r#"^\s*@(?:use|forward)\s+["']([^"']+)["'](?:\s+as\s+([\w*-]+))?"#) },
    source: path,
    specifiers: |found| namespace(found.get(1).unwrap_or(""), found.get(2)),
};

const IMPORT: ImportPattern =
    ImportPattern { pattern: Pattern { starts: b"@", pattern: || js_regex!(r#"^\s*@import\s+["']([^"']+)["']"#) }, source: path, specifiers: |_| Vec::new() };

/// The indented syntax writes a path without quotes too.
const BARE_IMPORT: ImportPattern = ImportPattern {
    pattern: Pattern { starts: b"@", pattern: || js_regex!(r"^\s*@(?:use|forward|import)\s+([\w./~-]+)\s*$") },
    source: path,
    specifiers: |found| namespace(found.get(1).unwrap_or(""), None),
};

// port: src/extractors/plugins/stylesheet/index.ts#getSource@a16e78f97119
fn path<'t>(found: &Match<'t>) -> Option<Cow<'t, str>> {
    source(found.get(1)?.into())
}

/// The name an import is used by: the one behind `as`, or that of the file (`../theme/_colors` → `colors`). None for `*`.
///
// port: src/extractors/plugins/stylesheet/index.ts#useNamespace@ef02bc442667
fn namespace<'t>(path: &'t str, alias: Option<&'t str>) -> Vec<Cow<'t, str>> {
    if alias == Some("*") {
        return Vec::new();
    }
    let file = path.rsplit('/').next().unwrap_or(path);
    let file = file.strip_suffix(".scss").or_else(|| file.strip_suffix(".sass")).unwrap_or(file);
    vec![alias.unwrap_or(file.strip_prefix('_').unwrap_or(file)).into()]
}

/// The calls of a mixin, whose name is the first group of `pattern`. Its characters are the same in the line and in `code`.
fn each_include<'t>(line: &Line<'t>, code: &str, pattern: &js_regex::JsRegex, calls: &mut Calls<'t>) {
    for found in pattern.match_all(code) {
        let Some(name) = found.span(1).map(|span| &line.text[span]) else { continue };
        calls.add(line, name, name.rsplit('.').next().unwrap_or(name), found.start());
    }
}

/// A call in a value: `spacing(2)`, `theme.shade($c, 10%)`. A function of CSS or of Sass, or of one of its modules, is none
/// of the project; a module that the project uses may have a `shade` of its own.
///
/// It finds what `/(?<![\w$@.#%-])(?:([\w-]+)\.)?([a-zA-Z_][\w-]*)\(/g` does, by going back from each `(`.
///
// port: src/extractors/plugins/stylesheet/index.ts#FUNCTION_CALL@f23cd244a416
// port: src/extractors/plugins/stylesheet/index.ts#FUNCTION_CALL.buildName@7068f7461542
const FUNCTION_CALL: CallPattern = CallPattern {
    may_be_in: |line| line.has(has::PAREN),
    read: |line, code, calls| {
        for (start, leaf, end) in function_calls(code) {
            let builtin = if start < leaf { is_module(&code[start..leaf - 1]) } else { is_builtin(&code[leaf..end]) };
            if !builtin {
                calls.add(line, &line.text[start..end], &code[leaf..end], start);
            }
        }
    },
};

/// Where each call in the code begins, where the last part of its name does, and where that ends.
fn function_calls(code: &str) -> impl Iterator<Item = (usize, usize, usize)> + '_ {
    let bytes = code.as_bytes();
    bytes.iter().enumerate().filter(|(_, byte)| **byte == b'(').filter_map(|(end, _)| {
        let leaf = word_start(bytes, end);
        if leaf == end || !(bytes[leaf].is_ascii_alphabetic() || bytes[leaf] == b'_') {
            return None;
        }
        let start = if leaf > 0 && bytes[leaf - 1] == b'.' { word_start(bytes, leaf - 1) } else { leaf };
        let named = start == leaf || start < leaf - 1;
        let free = start == 0 || !matches!(bytes[start - 1], b'$' | b'@' | b'.' | b'#' | b'%');
        (named && free).then_some((start, leaf, end))
    })
}

/// Where the word that ends before `end` begins: letters, digits, `_` and `-`.
fn word_start(bytes: &[u8], end: usize) -> usize {
    bytes[..end].iter().rposition(|byte| !(is_word_byte(*byte) || *byte == b'-')).map_or(0, |at| at + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_is_found_where_the_pattern_finds_it() {
        const PIECES: [&str; 16] = ["kit", ".", "(", "(", "-", "$", "@", "#", "%", "2", " ", ")", "é", "_a", "Shade", "{"];
        let pattern = js_regex!(r"(?<![\w$@.#%-])(?:([\w-]+)\.)?([a-zA-Z_][\w-]*)\(", "g");
        let mut state = 3u64;
        for _ in 0..200_000 {
            let mut code = String::new();
            for _ in 0..9 {
                state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
                code.push_str(PIECES[(state >> 33) as usize % PIECES.len()]);
            }
            let plain: Vec<_> = pattern.match_all(code.as_str()).filter_map(|m| m.span(2).map(|leaf| (m.start(), leaf.start, leaf.end))).collect();
            assert_eq!(function_calls(&code).collect::<Vec<_>>(), plain, "{code:?}");
        }
    }
}
