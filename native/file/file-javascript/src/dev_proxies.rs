//! The addresses that a development server hands on.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::trim;

use crate::index::Index;
use crate::node_utils::{is_name, key_of, pairs_of};
use crate::records::{ProxyRule, Text};
use crate::service_config::js_base_ref_of;
use crate::shared::node_helpers::literal_string;
use crate::shared::proxy_kit::{is_http_target, prefix_of_pattern, quoted, rewrite_prefix};
use crate::syntax::{fields, kinds, Steps};

/// The pairs of an object that says how a proxy works.
type Options<'t> = Vec<(Text<'t>, Node<'t>)>;

fn option<'t>(options: &Options<'t>, name: &str) -> Option<Node<'t>> {
    options.iter().find(|(key, _)| key == name).map(|(_, value)| *value)
}

// port: src/extractors/plugins/javascript/dev-proxies.ts#stringValue@290b6bb84ae8
fn string_value<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    literal_string(index, node, false, false)
}

/// The address that an expression names, or the one that stands there for a variable of the environment that is not set.
///
// port: src/extractors/plugins/javascript/dev-proxies.ts#targetOf@43795d6a4a05
fn target_of(written: &str) -> Option<Text<'static>> {
    let base = js_base_ref_of(written)?;
    let target = if base.kind == "literal" { Some(base.key) } else { base.fallback };
    target.filter(|target| is_http_target(target))
}

/// The address in the options that a function of the file returns for a call, with what the call gives it put in: with
/// `function club(port) { return { target: `http://localhost:${port}` } }` that of `club(8084)`.
///
// port: src/extractors/plugins/javascript/dev-proxies.ts#helperTarget@3d56972c9c9e
fn helper_target<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Text<'static>> {
    let (k, f) = (kinds(), fields());
    let name = call.text_of(f.function).filter(|name| is_name(name))?;
    let function = index.of(k.function_declaration).find(|function| function.text_of(f.name) == Some(name))?;
    let returned = function.child(f.body)?.named_children().find(|statement| statement.is(k.return_statement))?.named_child(0);
    let target = option(&pairs_of(index, returned.filter(|returned| returned.is(k.object))?), "target")?;
    let arguments: Vec<_> = call.child(f.arguments).into_iter().flat_map(Node::named_children).filter(|argument| !argument.is(k.comment)).collect();
    let parameters = function.child(f.parameters).into_iter().flat_map(Node::named_children);
    let mut values: LookupMap<&str, Text> = LookupMap::new();
    for (parameter, argument) in parameters.zip(arguments) {
        let named = || parameter.named_children().find(|child| child.is(k.identifier));
        let name = if parameter.is(k.identifier) { Some(parameter) } else { parameter.child(f.pattern).or_else(|| parameter.child(f.left)).or_else(named) };
        let value = if argument.is(k.number) { Some(argument.text().into()) } else { string_value(index, Some(argument)) };
        if let (Some(name), Some(value)) = (name, value) {
            values.insert(name.text(), value);
        }
    }
    let filled = js_regex!(r"\$\{\s*([A-Za-z_$][\w$]*)\s*\}", "g")
        .replace_with(target.text(), |hole| hole.get(1).and_then(|name| values.get(name)).map_or(hole.as_str().to_string(), ToString::to_string));
    let either = js_regex!(r"^([\s\S]+?)\s*(?:\|\||\?\?)\s*([\s\S]+)$").exec(&*filled, 0);
    let written: Text = match either.and_then(|either| Some((either.get(1)?, either.get(2)?))) {
        Some((first, second)) if !values.contains_key(trim(first)) => second.into(),
        _ => values.get(trim(&filled)).map_or(filled.as_str().into(), |value| quoted(value)),
    };
    if written.contains("${") {
        None
    } else {
        target_of(&written)
    }
}

/// The beginning of a path after what a proxy makes of it: `rewrite: (path) => path.replace(/^\/api/, "")`,
/// `pathRewrite: { "^/api": "" }`.
///
// port: src/extractors/plugins/javascript/dev-proxies.ts#rewriteOf@1b1b6d8f2e16
fn rewrite_of<'t>(index: &Index<'t>, options: &Options<'t>, prefix: &str) -> Option<String> {
    let replaced = option(options, "rewrite")
        .and_then(|rewrite| js_regex!(r#"\.replace\(\s*\/((?:[^/\\]|\\.)+)\/[a-z]*\s*,\s*(['"`])([^'"`]*)\2\s*\)"#).exec(rewrite.text(), 0));
    if let Some((pattern, to)) = replaced.and_then(|replaced| Some((replaced.get(1)?, replaced.get(3)?))) {
        return rewrite_prefix(prefix, pattern, to);
    }
    let rewrites = option(options, "pathRewrite").filter(|map| map.is(kinds().object))?;
    pairs_of(index, rewrites).iter().find_map(|(pattern, to)| rewrite_prefix(prefix, pattern, &string_value(index, Some(*to))?))
}

/// The rules of the development server that a file configures: `server: { proxy: { "/api": { target } } }`,
/// `proxy: [{ context: ["/api"], target }]`, `app.use("/api", createProxyMiddleware({ target }))`.
///
// port: src/extractors/plugins/javascript/dev-proxies.ts#extractDevProxyRules@749ac2955ee2
pub fn extract_dev_proxy_rules<'t>(index: &Index<'t>) -> Vec<ProxyRule<'t>> {
    let (k, f) = (kinds(), fields());
    let path = index.file.path;
    let Some(config) = js_regex!(r"(?:^|\/)(?:(vite|vitest|vue|nuxt|webpack[\w.-]*)\.config|setupProxy)\.[cm]?[jt]s$").exec(path, 0) else { return Vec::new() };
    if !js_regex!(r"proxy", "i").test(index.text) {
        return Vec::new();
    }
    let via = match config.get(1) {
        Some(tool) if tool.starts_with("vite") => "vite",
        Some(_) => "webpack",
        None => "cra",
    };
    let mut rules = Vec::new();
    let mut hand_on = |pattern: &str, target: Option<Text<'static>>, options: &Options<'t>, at: Node<'t>| {
        let (Some(prefix), Some(target)) = (prefix_of_pattern(pattern), target) else { return };
        let rewrite_to = rewrite_of(index, options, &prefix).map(Text::Owned);
        rules.push(ProxyRule { path_prefix: prefix.into(), target, rewrite_to, via: via.into(), file: path.into(), line: Some(index.line(at)) });
    };
    let target_in = |options: &Options<'t>| option(options, "target").and_then(|target| target_of(target.text()));

    for pair in index.of(k.pair).filter(|pair| key_of(index, *pair).as_deref() == Some("proxy")) {
        let Some(value) = pair.child(f.value) else { continue };
        if value.is(k.object) {
            for rule in value.named_children().filter(|rule| rule.is(k.pair)) {
                let (Some(key), Some(value)) = (key_of(index, rule).filter(|key| !key.is_empty()), rule.child(f.value)) else { continue };
                if value.is(k.object) {
                    let options = pairs_of(index, value);
                    hand_on(&key, target_in(&options), &options, rule);
                } else {
                    let target = if value.is(k.call_expression) { helper_target(index, value) } else { target_of(value.text()) };
                    hand_on(&key, target, &Vec::new(), rule);
                }
            }
        } else if value.is(k.array) {
            for rule in value.named_children().filter(|rule| rule.is(k.object)) {
                let options = pairs_of(index, rule);
                let context = option(&options, "context");
                let list = context.filter(|context| context.is(k.array));
                let contexts: Vec<_> = list.map_or_else(|| vec![context], |list| list.named_children().map(Some).collect());
                for context in contexts.into_iter().filter_map(|context| string_value(index, context)).filter(|context| !context.is_empty()) {
                    hand_on(&context, target_in(&options), &options, rule);
                }
            }
        }
    }

    for call in index.of(k.call_expression) {
        if !call.text_of(f.function).is_some_and(|name| js_regex!(r"^(?:createProxyMiddleware|proxy)$").test(name)) {
            continue;
        }
        let Some(list) = call.child(f.arguments) else { continue };
        let Some(options) = list.named_children().find(|argument| argument.is(k.object)) else { continue };
        let options = pairs_of(index, options);
        let uses = || {
            call.parent()
                .and_then(Node::parent)
                .filter(|outer| outer.is(k.call_expression) && outer.text_of(f.function).is_some_and(|name| name.ends_with(".use")))
        };
        let context = string_value(index, list.named_child(0))
            .or_else(|| string_value(index, option(&options, "pathFilter")))
            .or_else(|| string_value(index, option(&options, "context")))
            .or_else(|| string_value(index, uses()?.child(f.arguments)?.named_child(0)));
        if let Some(context) = context {
            hand_on(&context, target_in(&options), &options, call);
        }
    }
    rules
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Grammar;

    fn read(path: &str, text: &str) -> String {
        let row = |rule: &ProxyRule| {
            let to = rule.rewrite_to.as_ref().map_or(String::new(), |to| format!("({to})"));
            format!("{} {}{} {} {}", rule.via, rule.path_prefix, to, rule.target, rule.line.unwrap_or_default())
        };
        let file = file_core::File { path, ..Default::default() };
        let tree = crate::read(Grammar::Tsx, text).expect("there is a tree");
        extract_dev_proxy_rules(&Index::new(&file, &tree, "typescript", false)).iter().map(row).collect::<Vec<_>>().join(", ")
    }

    #[test]
    fn a_server_hands_paths_on() {
        let rules = "server: { proxy: {\n '/api': { target: process.env.CLUBS ?? 'http://clubs:80', rewrite: (p) => p.replace(/^\\/api/, '/v1') },\n '/cup': 'http://cup', '/away': '/away', '/(a)': 'http://away' } }";
        assert_eq!(read("league/vite.config.ts", &format!("export default {{ {rules} }}")), "vite /api(/v1) http://clubs:80 2, vite /cup http://cup 3");
        assert_eq!(read("league/clubs.ts", &format!("export default {{ {rules} }}")), "");
        let list = "module.exports = { devServer: { proxy: [{ context: ['/api', '^/cup', goals], target: 'http://clubs', pathRewrite: { '^/away': '/x', '^/api': '' } }] } }";
        assert_eq!(read("webpack.dev.config.js", list), "webpack /api() http://clubs 1, webpack /cup http://clubs 1");
    }

    #[test]
    fn a_function_returns_the_options_of_a_proxy() {
        let function = "function club(name, port = 1, target = env.CLUB) { return { target: target || `http://${name}:${port}` } }\n";
        for (call, expected) in
            [("club('home', 8084)", "vite /api http://home:8084 2"), ("club('home')", ""), ("club('home', 1, 'http://away')", ""), ("cup('home', 1)", "")]
        {
            assert_eq!(read("vite.config.js", &format!("{function}export default {{ proxy: {{ '/api': {call} }} }}")), expected, "{call}");
        }
        let given = "function club(target: string) { return { target: target } }\nexport default { proxy: { '/api': club('http://home') } }";
        assert_eq!(read("vite.config.ts", given), "vite /api http://home 2");
    }

    #[test]
    fn a_middleware_hands_a_path_on() {
        for (text, expected) in [
            ("app.use('/api', createProxyMiddleware({ target: 'http://clubs' }))", "cra /api http://clubs 1"),
            ("app.use(createProxyMiddleware('/cup', { target: 'http://clubs' }))", "cra /cup http://clubs 1"),
            ("app.use(proxy({ target: 'http://clubs', pathFilter: '/away/**' }))", "cra /away http://clubs 1"),
            ("app.use(path, proxy({ target: 'http://clubs' }))", ""),
            ("app.get('/api', proxy({ target: 'http://clubs' }))", ""),
        ] {
            assert_eq!(read("src/setupProxy.js", text), expected, "{text}");
        }
    }
}
