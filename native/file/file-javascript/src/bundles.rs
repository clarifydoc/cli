//! What a bundler has put together: the modules of the project once more, with the libraries that they load.

use file_core::File;
use js_regex::{js_regex, units};
use model::{first_units, trim_start};

use crate::prepare::Outcome;

/// Why a file that no one writes is not read.
///
// port: src/extractors/plugins/javascript/bundles.ts#bundlePreprocess@709a373c4b06
pub fn bundle_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    if js_regex!(r"^[^\S\r\n\u2028\u2029]*window\.DocInsight\s*=", "m").test(first_units(file.text, 400)) {
        return Some(Outcome::Skip("generated documentation data, not source".to_string()));
    }
    bundler_of(file.text).map(|bundler| Outcome::Skip(format!("built {bundler} bundle, not source")))
}

/// The bundler that wrote a file, by what each writes before the first module.
///
// port: src/extractors/plugins/javascript/bundles.ts#bundlerOf@235d895a2984
fn bundler_of(text: &str) -> Option<&'static str> {
    let head = first_units(text, 4096);
    if is_minified(text, head) {
        return Some("minified");
    }
    if js_regex!(r"^\/\*{6}\/[^\n]*\bwebpackBootstrap\b", "m").test(head)
        || js_regex!(r"^\/\*{6}\/[^\n]*\b__webpack_(?:require|modules)__\b", "m").test(head)
        || js_regex!(r#"^[^\S\r\n\u2028\u2029]*(?:"use strict";\s*)?\(\s*(?:window|self|this|globalThis)(?:\[\s*["']webpack(?:Jsonp|Chunk)[\w$]*["']\s*\]|\.webpack(?:Jsonp|Chunk)[\w$]*)\s*="#, "m").test(head)
    {
        return Some("webpack");
    }
    if js_regex!(r"\bparcelRequire[\w$]*\s*=|\$parcel\$global\b").test(head) {
        return Some("Parcel");
    }
    if js_regex!(r"^(?:require\s*=\s*)?\(function(?:\(\)\s*\{\s*function r|\s+e)\((?:e,n,t|t,n,r)\)\s*\{\s*function (?:o\(i,f\)|s\(o,u\))\s*\{")
        .test(trim_start(head))
    {
        return Some("browserify");
    }
    let modules = || js_regex!(r"^\/\/ [\w@.\-/]+\.(?:[cm]?[jt]sx?|vue|svelte|json)$", "gm").match_all(text);
    if js_regex!(r"^var __(?:commonJS|esm|toESM|toCommonJS|require) = ", "m").test(head) && modules().nth(1).is_some() {
        return Some("esbuild");
    }
    let is_region = js_regex!(r"^\/\/#region [\w@.\-/]+\.(?:[cm]?[jt]sx?|vue|svelte|json)$", "m").test(head) && js_regex!(r"^\/\/#endregion\b", "m").test(text);
    is_region.then_some("Rolldown")
}

/// Whether the code of a long file begins with a line that no one writes, behind the comments at its top.
// port: src/extractors/plugins/javascript/bundles.ts#LEADING_COMMENTS_RE@6e299605dc78
fn is_minified(text: &str, head: &str) -> bool {
    const LINE: usize = 3000;
    if units(text) <= 20_000 {
        return false;
    }
    let comments = js_regex!(r"^(?:\s+|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*").exec(head, 0).map_or(0, |comments| comments.end());
    let code = first_units(&text[comments..], LINE + 1);
    units(code) >= LINE && !first_units(code, LINE).contains('\n')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> Option<String> {
        match bundle_preprocess(&File { text, ..File::default() }) {
            Some(Outcome::Skip(why)) => Some(why),
            _ => None,
        }
    }

    #[test]
    fn a_bundler_is_known_by_its_first_lines() {
        for (bundler, text) in [
            ("webpack", "/******/ (function(modules) { // webpackBootstrap"),
            ("webpack", "a\n/******/ \tvar x = __webpack_require__(1);"),
            ("webpack", "\n \"use strict\"; (window[\"webpackJsonp\"] = window[\"webpackJsonp\"] || []).push([])"),
            ("webpack", "(self.webpackChunkclub = self.webpackChunkclub || []).push([])"),
            ("Parcel", "parcelRequire = (function (modules, cache) {"),
            ("browserify", "\n(function(){function r(e,n,t){function o(i,f){"),
            ("browserify", "require=(function e(t,n,r){function s(o,u){"),
            ("esbuild", "var __commonJS = (cb) => cb;\n// src/club.ts\n// node_modules/car/index.js\n"),
            ("Rolldown", "//#region src/club.ts\n//#endregion"),
        ] {
            assert_eq!(read(text), Some(format!("built {bundler} bundle, not source")), "{text}");
        }
        assert_eq!(read(" window.DocInsight = {}"), Some("generated documentation data, not source".to_string()));
    }

    #[test]
    fn source_is_read() {
        for text in
            ["", "const webpackBootstrap = 1", "var __esm = 1\n// src/club.ts\n", "//#region Clubs of the league\n//#endregion", "//#region src/club.ts\n"]
        {
            assert_eq!(read(text), None, "{text}");
        }
        assert_eq!(read(&format!("{}window.DocInsight = {{}}", "\n".repeat(400))), None);
        assert_eq!(read(&format!("{}parcelRequire = 1", "\n".repeat(4096))), None);
    }

    #[test]
    fn a_long_file_in_one_line_is_minified() {
        let is_minified = |text: &str| read(text) == Some("built minified bundle, not source".to_string());
        let code = "club();".repeat(3000);
        assert!(is_minified(&code) && is_minified(&format!("/* League\n */ // one\n\n{code}")));
        assert!(!is_minified(&code[..20_000]) && is_minified(&code[..20_001]));
        let broken = |at: usize| format!("{}\n{code}", &code[..at]);
        assert_eq!([2999, 3000].map(|at| is_minified(&broken(at))), [false, true]);
        // A sign of two units at the end of what is looked at.
        assert!(is_minified(&format!("{}\u{1f3c6}\n{code}", &code[..2999])));
    }
}
