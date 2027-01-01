//! How a page is rendered, where its file, a layout or the configuration states it: by the server for each request (`ssr`), when
//! the application is built (`ssg`), again after a time (`isr`), or by the browser (`csr`).

use file_core::without_comments;
use js_regex::{dynamic, escape, js_regex};
use model::{split_top_level, trim, Split, Writer};

use crate::index::Index;
use crate::records::{Json, RouteFact};
use crate::routes::file_routes::{file_address, Place, PAGE};
use crate::shared::text_scan::matching_bracket;

/// What is switched on and what is switched off, in the order in which the keys came first.
#[derive(Debug, Default, PartialEq)]
struct Switches(Vec<(&'static str, bool)>);

impl Switches {
    fn set(&mut self, key: &'static str, value: bool) {
        match self.0.iter_mut().find(|(known, _)| *known == key) {
            Some((_, known)) => *known = value,
            None => self.0.push((key, value)),
        }
    }

    fn get(&self, key: &str) -> Option<bool> {
        self.0.iter().find(|(known, _)| *known == key).map(|(_, value)| *value)
    }

    fn write(&self, out: &mut Writer) {
        out.object(|out| self.0.iter().for_each(|(key, value)| out.key(key).boolean(*value)));
    }
}

/// What stands between the braces of the object that opens at a place.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#objectBody@a3a958a3644e
fn object_body(text: &str, open: usize) -> Option<&str> {
    let end = if text[open..].starts_with('{') { matching_bracket(text, open, "\"'`")? } else { return None };
    Some(&text[open + 1..end])
}

/// The keys of an object with their values.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#entriesOf@1e79c85eb286
fn entries_of(body: &str) -> Vec<(&str, &str)> {
    let entry = |piece| {
        let found = js_regex!(r#"^(?:(['"`])([^'"`]*)\1|([A-Za-z_$][\w$]*))\s*:\s*([\s\S]*)$"#).exec(piece, 0)?;
        Some((found.get(2).or(found.get(3))?, trim(found.get(4)?)))
    };
    split_top_level(body, Split { trim: true, drop_blank: true, ..Split::default() }).into_iter().filter_map(entry).collect()
}

fn as_boolean(value: &str) -> Option<bool> {
    match value {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

/// A boolean, or whether a number of seconds is more than none.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#literal@3c8adeed860d
fn as_time(value: &str) -> Option<bool> {
    as_boolean(value).or_else(|| js_regex!(r"^\d+(?:\.\d+)?$").test(value).then(|| value.parse().is_ok_and(|seconds: f64| seconds > 0.0)))
}

/// Whether a file exports a name.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#exportsName@6305070182e9
fn exports_name(text: &str, name: &str) -> bool {
    let name = &*escape(name);
    let declared = dynamic(&format!(r"\bexport\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s+{name}\b"), "");
    let listed = || dynamic(&format!(r"\bexport\s*\{{[^}}]*(?:\bas\s+{name}\b|(?<![\w$.]){name}(?![\w$]))[^}}]*\}}"), "");
    declared.is_ok_and(|pattern| pattern.test(text)) || listed().is_ok_and(|pattern| pattern.test(text))
}

/// Whether a file hands on what it does not name.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#forwardsUnknownExports@f7a0f73c8298
fn forwards_unknown_exports(text: &str) -> bool {
    js_regex!(r"\bexport\s*\*\s*from\b").test(text) || js_regex!(r"\bexport\s*\{[^}]*\}\s*from\b").test(text)
}

// port: src/extractors/plugins/javascript/routes/render-mode.ts#GET_INITIAL_PROPS@3593ec79b162
fn has_initial_props(text: &str) -> bool {
    js_regex!(r"\.getInitialProps\s*=|\bstatic\s+(?:async\s+)?getInitialProps\b").test(text)
}

/// The mode of a page of `pages/`, unless the file hides what it exports.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#nextPagesMode@cfc046cb7dba
fn next_pages_mode(text: &str) -> Option<&'static str> {
    if exports_name(text, "getServerSideProps") || has_initial_props(text) {
        return Some("ssr");
    }
    if !exports_name(text, "getStaticProps") {
        return (!forwards_unknown_exports(text)).then_some("csr");
    }
    // How long a page is good is said in what `getStaticProps` returns, up to the next export.
    let declared = js_regex!(r"\bexport\s+(?:async\s+)?(?:function\s+getStaticProps\b|(?:const|let|var)\s+getStaticProps\b)").exec(text, 0);
    let rest = &text[declared.map_or(0, |declared| declared.end())..];
    let rest = &rest[..js_regex!(r"^export\b", "m").exec(rest, 0).map_or(rest.len(), |next| next.start())];
    match js_regex!(r"\brevalidate\s*:\s*([\w$.]+)").first_group(rest) {
        Some("0") => None,
        None | Some("false") => Some("ssg"),
        Some(_) => Some("isr"),
    }
}

/// What a `page` or a `layout` of `app/` states of itself and of all below it.
struct SegmentConfig<'t> {
    dynamic: Option<&'t str>,
    /// Seconds, or `false` for never.
    revalidate: Option<&'t str>,
    has_static_params: bool,
}

impl<'t> SegmentConfig<'t> {
    // port: src/extractors/plugins/javascript/routes/render-mode.ts#nextSegmentConfig@fea22eb93381
    fn of(text: &'t str) -> Self {
        let dynamic = js_regex!(r#"\bexport\s+const\s+dynamic\s*(?::[^=]+)?=\s*(['"`])(force-dynamic|force-static|error|auto)\1"#).exec(text, 0);
        SegmentConfig {
            dynamic: dynamic.and_then(|dynamic| dynamic.get(2)).filter(|dynamic| *dynamic != "auto"),
            revalidate: js_regex!(r"\bexport\s+const\s+revalidate\s*(?::[^=]+)?=\s*(false|\d+)\b").first_group(text),
            has_static_params: exports_name(text, "generateStaticParams"),
        }
    }

    fn is_empty(&self) -> bool {
        self.dynamic.is_none() && self.revalidate.is_none() && !self.has_static_params
    }

    fn write(&self, out: &mut Writer) {
        out.object(|out| {
            if let Some(mode) = self.dynamic {
                out.key("dynamic").text(mode);
            }
            match self.revalidate.map(str::parse::<f64>) {
                Some(Ok(seconds)) if seconds.is_finite() => out.key("revalidate").fraction(seconds),
                Some(Ok(_)) => out.key("revalidate").null(),
                Some(Err(_)) => out.key("revalidate").boolean(false),
                None => {}
            }
            if self.has_static_params {
                out.key("staticParams").boolean(true);
            }
        });
    }
}

// port: src/extractors/plugins/javascript/routes/render-mode.ts#svelteOptions@a59794c5b258
fn svelte_options(text: &str) -> Switches {
    let mut options = Switches::default();
    for option in js_regex!(r"\bexport\s+const\s+(ssr|csr|prerender)\s*(?::[^=]+)?=\s*(true|false)\b", "g").match_all(text) {
        let is_on = option.get(2) == Some("true");
        match option.get(1) {
            Some("ssr") => options.set("ssr", is_on),
            Some("prerender") => options.set("prerender", is_on),
            _ => {}
        }
    }
    options
}

/// What a rule of Nuxt says: `{ prerender: true, isr: 3600 }`.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#nuxtRule@884ea3fec5fe
fn nuxt_rule(body: &str) -> Switches {
    let mut rule = Switches::default();
    for (key, value) in entries_of(body) {
        let (key, value) = match key {
            "ssr" => ("ssr", as_boolean(value)),
            "prerender" => ("prerender", as_boolean(value)),
            "isr" | "swr" => ("isr", as_time(value)),
            _ => continue,
        };
        if let Some(value) = value {
            rule.set(key, value);
        }
    }
    rule
}

// port: src/extractors/plugins/javascript/routes/render-mode.ts#nuxtRuleMode@618056db286b
fn nuxt_rule_mode(rule: &Switches) -> Option<&'static str> {
    if rule.get("prerender") == Some(true) {
        Some("ssg")
    } else if rule.get("isr") == Some(true) {
        Some("isr")
    } else {
        rule.get("ssr").map(|by_server| if by_server { "ssr" } else { "csr" })
    }
}

/// The rules that `nuxt.config` has for paths, and whether no page is rendered by the server.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#nuxtConfigFact@e649af376867
fn nuxt_config(text: &str) -> Option<String> {
    let call = js_regex!(r"\bdefineNuxtConfig\s*\(\s*\{|\bexport\s+default\s*\{").exec(text, 0)?;
    let top = entries_of(object_body(text, call.end() - 1)?);
    let is_off = top.contains(&("ssr", "false"));
    let mut rules = Vec::new();
    for body in top.iter().filter(|(key, _)| *key == "routeRules").filter_map(|(_, value)| object_body(value, 0)) {
        for (pattern, value) in entries_of(body) {
            let rule = object_body(value, 0).map(nuxt_rule).unwrap_or_default();
            if !rule.0.is_empty() && pattern.starts_with('/') {
                rules.push((pattern, rule));
            }
        }
    }
    if !is_off && rules.is_empty() {
        return None;
    }
    let write_rule = |out: &mut Writer, (pattern, rule): (&str, Switches)| {
        out.object(|out| {
            out.key("pattern").text(pattern);
            rule.write(out.key("rule"));
        });
    };
    Some(of_framework("nuxt-config", |out| {
        out.key("rules").list(rules, write_rule);
        if is_off {
            out.key("ssr").boolean(false);
        }
    }))
}

/// The rule that a page of Nuxt has for itself: `defineRouteRules({ … })`.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#nuxtPageMode@a75e53d15809
fn nuxt_page_mode(text: &str) -> Option<&'static str> {
    let call = js_regex!(r"\bdefineRouteRules\s*\(\s*\{").exec(text, 0)?;
    nuxt_rule_mode(&nuxt_rule(object_body(text, call.end() - 1)?))
}

fn of_framework(framework: &str, write: impl FnOnce(&mut Writer)) -> String {
    Writer::text_of(|out| {
        out.object(|out| {
            out.key("fw").text(framework);
            write(out);
        });
    })
}

fn of_mode(framework: &str, mode: &str) -> String {
    of_framework(framework, |out| out.key("mode").text(mode))
}

/// What a file of Next.js states.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#NEXT_APP_FILE@b3cae9723734
fn next_mode(text: &str, path: &str) -> Option<String> {
    let of_app = js_regex!(r"^(?:src\/)?app\/(?:.*\/)?(page|layout)\.(?:tsx?|jsx?)$").first_group(path);
    let is_of_pages = js_regex!(r"^(?:src\/)?pages\/").test(path);
    if of_app.is_none() && !is_of_pages {
        return None;
    }
    let text = without_comments(text, b"\"'`");
    if js_regex!(r"^(?:src\/)?pages\/_app\.(?:tsx?|jsx?)$").test(path) {
        // What the shell does for each page. Nothing is known of one that hides what it exports.
        let has_props = has_initial_props(&text);
        return Some(of_framework("next-shell", |out| {
            let out = out.key("initialProps");
            if has_props || !forwards_unknown_exports(&text) {
                out.boolean(has_props);
            } else {
                out.null();
            }
        }));
    }
    let is_page = file_address(Place { path, frameworks: &["nextjs"] }).is_some_and(|address| address.kind == PAGE);
    if is_page && is_of_pages {
        return next_pages_mode(&text).map(|mode| of_mode("next-pages", mode));
    }
    let role = of_app.filter(|role| is_page || *role == "layout")?;
    let config = SegmentConfig::of(&text);
    (!config.is_empty()).then(|| {
        of_framework("next-app", |out| {
            out.key("role").text(role);
            config.write(out.key("opts"));
        })
    })
}

/// What a page or a layout of SvelteKit states.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#SVELTE_OPTION_FILE@23157c96ca04
fn svelte_mode(text: &str, path: &str) -> Option<String> {
    let role = js_regex!(r"(?:^|\/)(?:src\/)?routes\/(?:.*\/)?\+(page|layout)(?:\.server)?\.[jt]s$").first_group(path)?;
    let options = svelte_options(&without_comments(text, b"\"'`"));
    (!options.0.is_empty()).then(|| {
        of_framework("sveltekit", |out| {
            out.key("role").text(role);
            options.write(out.key("opts"));
        })
    })
}

/// What the configuration or a page of Nuxt states. The page is a file with a template, of which all is read.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#NUXT_CONFIG@ca97165a1f01
fn nuxt_mode(index: &Index, path: &str) -> Option<String> {
    if js_regex!(r"(?:^|\/)nuxt\.config\.[cm]?[jt]s$").test(path) {
        return nuxt_config(&without_comments(index.text, b"\"'`"));
    }
    file_address(Place { path, frameworks: &["nuxt"] }).filter(|address| address.kind == PAGE)?;
    nuxt_page_mode(&without_comments(index.file.text, b"\"'`")).map(|mode| of_mode("nuxt-page", mode))
}

/// What a file states of how pages are rendered.
///
// port: src/extractors/plugins/javascript/routes/render-mode.ts#inferRenderModeFacts@1fa8ca03794e
// port: src/extractors/plugins/javascript/routes/render-mode.ts#RENDER_MODE@6da3724d435b
pub fn render_mode_fact<'t>(index: &Index<'t>, place: Place) -> Option<RouteFact<'t>> {
    let of_next = if place.is_in("nextjs") { next_mode(index.text, place.path) } else { None };
    let of_svelte = || if place.is_in("sveltekit") { svelte_mode(index.text, place.path) } else { None };
    let of_nuxt = || if place.is_in("nuxt") { nuxt_mode(index, place.path) } else { None };
    let data = of_next.or_else(of_svelte).or_else(of_nuxt)?;
    Some(RouteFact { kind: "render-mode", line: 1, owner: None, data: Json(data) })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rule_keeps_the_place_of_its_first_key() {
        assert_eq!(nuxt_rule("isr: 60, ssr: false, 'swr': false, prerender: yes"), Switches(vec![("isr", false), ("ssr", false)]));
        assert_eq!(nuxt_rule("swr: 0.0, redirect: '/clubs'"), Switches(vec![("isr", false)]));
    }

    #[test]
    fn a_page_that_is_good_for_a_time_is_made_again() {
        let page = |rest: &str| next_pages_mode(&["export async function getStaticProps() { return { props: {}", rest].concat());
        assert_eq!(page(" } }"), Some("ssg"));
        assert_eq!(page(", revalidate: 60 } }"), Some("isr"));
        assert_eq!(page(", revalidate: 0 } }"), None);
        assert_eq!(page(" } }\nexport const other = { revalidate: 60 }"), Some("ssg"));
        assert_eq!(next_pages_mode("export { default } from './Club'"), None);
        assert_eq!(next_pages_mode("export { getProps as getServerSideProps }"), Some("ssr"));
    }
}
