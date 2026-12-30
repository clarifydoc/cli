//! What the text of a file says of the file as a whole: whether someone wrote it, and how many lines it has.

use std::borrow::Cow;

use js_regex::{js_regex, offset_of, units};
use model::trim_start;

use crate::marks::{Mark, Marks};
use crate::source::Source;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Flags {
    pub minified: bool,
    /// It opens as a build of a library does, or with a licence. Which library it is a language says, by its banners.
    pub vendored: bool,
    pub generated: bool,
    /// The lines of the text as an editor counts them.
    pub lines: usize,
}

/// So much of a text is read for a licence and for what a generator writes, in UTF-16 units.
const HEAD: usize = 4096;
/// And for the banner of a library.
const BANNER: usize = 200;

/// A shorter text is never called minified.
const LEAST_MINIFIED: usize = 2000;
const LONGEST_LINE: usize = 5000;
const MEAN_LINE: usize = 200;

// port: src/core/file-flags.ts#flagsOf@1efe13ae9c41
pub fn of(source: &Source, marks: &Marks) -> Flags {
    Flags {
        minified: is_minified(source, marks),
        vendored: is_vendored(source.text().as_str(), marks),
        generated: is_generated(source.text().as_str(), marks),
        lines: count_lines(source),
    }
}

// port: src/extractors/shared/source-lines.ts#countLines@5932bd7bfd60
fn count_lines(source: &Source) -> usize {
    let text = source.text().as_str();
    source.feeds() + usize::from(!text.is_empty() && !text.ends_with('\n'))
}

// port: src/core/security-scanner.ts#isMinifiedSource@1cd07e265c02
// port: src/core/security-scanner.ts#BUNDLE_MARKER_RE@76b0c97ad113
fn is_minified(source: &Source, marks: &Marks) -> bool {
    let text = source.text();
    let whole = text.as_str();
    // No text has more units than bytes.
    if whole.len() < LEAST_MINIFIED {
        return false;
    }
    let length = if text.is_ascii() { whole.len() } else { units(whole) };
    if length < LEAST_MINIFIED {
        return false;
    }
    if marks.has(Mark::BUNDLE) && js_regex!(r"__webpack_require__|webpackJsonp|webpackChunk|\bparcelRequire\b|System\.register\(").test(text) {
        return true;
    }
    let long = || source.longest() >= LONGEST_LINE && (text.is_ascii() || whole.split('\n').any(|line| units(line) >= LONGEST_LINE));
    length >= MEAN_LINE * (source.feeds() + 1) || long()
}

/// The first `count` UTF-16 units of a text. A character that ends past them is part of it: no pattern asks for one here.
pub fn head(text: &str, count: usize) -> &str {
    if text.len() <= count {
        return text;
    }
    if text.as_bytes()[..count].is_ascii() {
        return &text[..count];
    }
    offset_of(text, count).map_or(text, |end| &text[..end])
}

/// The head of a text that has the mark in it.
fn marked_head<'t>(text: &'t str, marks: &Marks, mark: Mark) -> Option<&'t str> {
    let first = marks.places(mark).next()?;
    let head = head(text, HEAD);
    (first < head.len()).then_some(head)
}

// port: src/core/security-scanner.ts#isVendoredSource@e02d7b45a960
// port: src/core/security-scanner.ts#LIBRARY_BANNER_RE@11f70a72b709
fn is_vendored(text: &str, marks: &Marks) -> bool {
    trim_start(text).starts_with("/*!") && js_regex!(r"^\s*\/\*!\s*[A-Za-z][\w.\- ]*?\s(?:-\s*)?v\d+\.\d+").test(head(text, BANNER))
        || marked_head(text, marks, Mark::LICENCE).is_some_and(is_licensed)
}

// port: src/core/security-scanner.ts#LICENSE_FIELD_RE@f5ab0091b533
// port: src/core/security-scanner.ts#THIRD_PARTY_LICENSE_RE@6da921fd33e2
fn is_licensed(head: &str) -> bool {
    let own = if head.contains("License:") {
        Cow::Owned(js_regex!(r"^[^\S\n]*(?:(?:\/\/|#|\*|--)[^\S\n]*)?License:[^\n]*$", "gm").replace(head, ""))
    } else {
        Cow::Borrowed(head)
    };
    js_regex!(
        r"Permission is hereby granted|The MIT License|terms of the MIT License|opensource\.org\/licenses|You may use this code for any purpose|Released under the (?:MIT|BSD|Apache|GPL|LGPL|MPL)|Licensed under the (?:MIT|BSD|Apache|GPL|LGPL|MPL)",
        "i"
    )
    .test(&*own)
}

// port: src/core/generated-file-detector.ts#isGeneratedSource@654fd7110019
fn is_generated(text: &str, marks: &Marks) -> bool {
    marked_head(text, marks, Mark::GENERATED).is_some_and(|head| is_boilerplate(head) || is_signed(head))
}

/// What only a generator writes, though it does not say that it did.
// port: src/core/generated-file-detector.ts#GENERATOR_BOILERPLATE_RE@110c42e72537
// port: src/core/generated-file-detector.ts#TREE_SITTER_PARSER_RE@a70107f1b046
fn is_boilerplate(head: &str) -> bool {
    js_regex!(
        r"The following schema fragment specifies the expected content contained within this class|This object contains factory methods for each\s*(?:\*\s*)?Java content interface and Java element interface|\b[Aa]uto[ -]?[Gg]enerated by (?:the )?(?:[Ss]wagger [Cc]ode [Gg]enerator [Pp]rogram|OpenAPI Generator)\b|\bstatic const unsigned char llparse_blob\d+\[\]"
    )
    .test(head)
        || js_regex!(
            r#"^#include\s+["<]tree_sitter\/parser\.h[">][\s\S]*?^#define\s+LANGUAGE_VERSION\s+\d+\s*\n#define\s+STATE_COUNT\s+\d+"#,
            "m"
        )
        .test(head)
}

/// What a generator says of itself.
// port: src/core/generated-file-detector.ts#GENERATED_HEADER_RES@537bdfd4e553
// port: src/core/generated-file-detector.ts#GENERATED_NOTICE_RE@2448a2f6259e
fn is_signed(head: &str) -> bool {
    let signatures = [
        js_regex!(r"\bCode generated\b[^\n]*\bDO NOT EDIT\b"),
        js_regex!(r"<auto-generated\b", "i"),
        js_regex!(r"(?:^|[\s*#/])@generated\b", "m"),
        js_regex!(r"^[^\S\r\n\u2028\u2029]*@(?:javax\.annotation\.(?:processing\.)?|jakarta\.annotation\.)?Generated\b", "m"),
        js_regex!(r"\bThis (?:class|file) was generated by the (?:JAX-WS RI|XML-WS Tools|JavaTM Architecture for XML Binding)"),
        js_regex!(r"\bA Bison parser, made by GNU Bison\b"),
        js_regex!(r"\b(?:A lexical scanner )?generated by flex\b"),
        js_regex!(r"\bGenerated from \S+\.g4? by ANTLR\b"),
        js_regex!(r"\bGenerated (?:by|with) antlr(?:-ng|4ng|4)?\b", "i"),
        js_regex!(r"\$ANTLR \d+\.\d+"),
        js_regex!(
            r"\b(?:auto-?generated|automatically generated|generated (?:by|from|with))\b[^\n]*?\b(?:do not (?:edit|modify)|don'?t (?:edit|modify))\b",
            "i"
        ),
    ];
    js_regex!(r"generated|Bison|\$ANTLR", "i").test(head) && signatures.iter().any(|signature| signature.test(head))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flags(text: &str) -> Flags {
        of(&Source::new(text), &Marks::of(text, &crate::security::Search::shared().words))
    }

    /// `count` lines of `length` characters, each line with its end.
    fn lines(count: usize, length: usize, letter: &str) -> String {
        format!("{}\n", letter.repeat(length - 1)).repeat(count)
    }

    #[test]
    fn the_lines_are_those_of_an_editor() {
        for (text, lines) in [("", 0), ("goal", 1), ("goal\n", 1), ("goal\r\nclub", 2), ("goal\rclub", 1), ("\n\n", 2)] {
            assert_eq!(flags(text).lines, lines, "{text:?}");
        }
    }

    #[test]
    fn a_text_of_long_lines_is_minified() {
        assert!(flags(&"x".repeat(2000)).minified);
        assert!(!flags(&"x".repeat(1999)).minified);
        // The line behind the last feed counts too: 2010 characters in 11 lines.
        assert!(!flags(&lines(10, 201, "x")).minified);
        assert!(flags(&lines(10, 220, "x")).minified);
        assert!(flags(&(lines(100, 20, "x") + &"x".repeat(5000))).minified);
        assert!(!flags(&(lines(100, 20, "x") + &"x".repeat(4999))).minified);
    }

    #[test]
    fn the_length_of_a_text_is_counted_in_utf_16() {
        // 1999 characters of two bytes, and 1000 of four bytes that count twice.
        assert!(!flags(&"é".repeat(1999)).minified);
        assert!(flags(&"⚽".repeat(2000)).minified);
        assert!(!flags(&"🏆".repeat(999)).minified);
        assert!(flags(&"🏆".repeat(1000)).minified);
        assert!(!flags(&(lines(100, 20, "x") + &"é".repeat(4999))).minified);
        assert!(flags(&(lines(100, 20, "x") + &"é".repeat(5000))).minified);
    }

    #[test]
    fn a_text_of_a_bundler_is_minified() {
        let club = lines(100, 21, "x");
        for bundler in ["__webpack_require__(3)", "webpackJsonp", "webpackChunkclub", "parcelRequire", "System.register("] {
            assert!(flags(&format!("{club}{bundler}")).minified, "{bundler}");
            assert!(!flags(bundler).minified, "{bundler}");
        }
        for other in ["webpack.config", "myparcelRequire", "system.register("] {
            assert!(!flags(&format!("{club}{other}")).minified, "{other}");
        }
    }

    #[test]
    fn a_build_of_a_library_or_a_licence_at_the_top_is_vendored() {
        let vendored = [
            "/*! Club v1.2.3 | (c) */",
            "\n /*! Club UI - v1.11 */",
            "permission is hereby granted, free of charge",
            "The MIT License",
            "under the terms of the MIT License",
            "http://opensource.org/licenses/MIT",
            "You may use this code for any purpose",
            "Released under the MIT, the club's",
            "Licensed under the Apache",
            "License: ours\n The MIT License",
            "goal License: The MIT License",
        ];
        for text in vendored {
            assert!(flags(text).vendored, "{text}");
        }
        let own = [
            "/*! Club */",
            "/* Club v1.2 */",
            "goal /*! Club v1.2 */",
            "Licensed under the club",
            "You may use this code for football",
            "License: The MIT License",
            " * License: https://opensource.org/licenses/MIT",
            "-- License: The MIT License\r\n",
        ];
        for text in own {
            assert!(!flags(text).vendored, "{text}");
        }
    }

    #[test]
    fn only_the_head_of_a_text_is_read() {
        let banner = |before: &str| flags(&format!("/*! {} v1.2", before)).vendored;
        assert!(banner(&"c".repeat(191)));
        assert!(!banner(&"c".repeat(192)));
        for (text, letter) in [("The MIT License", "x"), ("The MIT License", "é"), ("The MIT License", "🏆")] {
            let units = letter.encode_utf16().count();
            let before = |count: usize| letter.repeat(count / units) + &"\n".repeat(count % units);
            assert!(flags(&(before(HEAD - text.len()) + text)).vendored, "{letter}");
            assert!(!flags(&(before(HEAD - text.len() + 1) + text)).vendored, "{letter}");
        }
        assert!(flags(&("x".repeat(HEAD - 11) + " @generated")).generated);
        assert!(!flags(&("x".repeat(HEAD - 10) + " @generated")).generated);
    }

    #[test]
    fn what_a_generator_writes_is_generated() {
        let generated = [
            "// Code generated by the garage. DO NOT EDIT.",
            "/* <Auto-Generated> */",
            "@generated",
            " * @generated by the garage",
            "import car;\n  @Generated(\"garage\")",
            "@javax.annotation.processing.Generated",
            "@jakarta.annotation.Generated",
            "This class was generated by the JAX-WS RI.",
            "This file was generated by the JavaTM Architecture for XML Binding",
            "/* A Bison parser, made by GNU Bison 3.8 */",
            "A lexical scanner generated by flex",
            "// Generated from Match.g4 by ANTLR 4.9",
            "generated with antlr-ng",
            "// $ANTLR 3.5 Match.g",
            "Automatically generated by the garage: please do not edit",
            "autogenerated, don't modify",
            "The following schema fragment specifies the expected content contained within this class.",
            "This object contains factory methods for each \n * Java content interface and Java element interface",
            "auto generated by the Swagger Code Generator Program.\nDo not edit",
            "NOTE: This class is auto generated by OpenAPI Generator",
            "static const unsigned char llparse_blob12[] = {",
            "#include \"tree_sitter/parser.h\"\n\n#define LANGUAGE_VERSION 14\n#define STATE_COUNT 22",
        ];
        for text in generated {
            assert!(flags(text).generated, "{text}");
        }
        let own = [
            "the report is generated from the match",
            "generated by the garage\nplease do not edit",
            "club@generated.example",
            "x @Generated",
            "a Bison in the garage",
            "$ANTLR",
            "The following schema fragment",
            "#include \"tree_sitter/parser.h\"",
        ];
        for text in own {
            assert!(!flags(text).generated, "{text}");
        }
    }
}
