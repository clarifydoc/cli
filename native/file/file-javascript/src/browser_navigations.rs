//! Pages that a browser is driven to: `page.goto("/clubs/1")` of Playwright and Puppeteer, `cy.visit("/login")` of Cypress,
//! `browser.url("/garage")` of WebdriverIO. Whether the file is a test is not asked here.

use file_tree::Node;
use js_regex::js_regex;
use model::trim;

use crate::index::Index;
use crate::records::{BrowserNavigation, Text};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

mod parts {
    file_tree::kinds! {
        crate::family();
        kinds: string_fragment, escape_sequence;
        fields: ;
    }
}

// port: src/extractors/plugins/javascript/browser-navigations.ts#extractBrowserNavigations@315f4d43f6b6
// port: src/extractors/plugins/javascript/browser-navigations.ts#GATE@d9f05557ea11
// port: src/extractors/plugins/javascript/browser-navigations.ts#PAGE_RECEIVER@44e86dcc7848
pub fn extract_browser_navigations<'t>(index: &Index<'t>) -> Vec<BrowserNavigation<'t>> {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"\.goto\(|\bcy\.visit\(|\bbrowser\.url\(").test(index.text) {
        return Vec::new();
    }
    let opened = |call: Node<'t>| {
        let callee = call.child_of(f.function, k.member_expression)?;
        let receiver = callee.text_of(f.object).unwrap_or_default();
        let is_driver = match callee.text_of(f.property)? {
            "goto" => js_regex!(r"(?:^|\.)(?:page|\w*Page)$").test(receiver),
            "visit" => receiver == "cy",
            "url" => receiver == "browser",
            _ => false,
        };
        if !is_driver {
            return None;
        }
        let address = call.child(f.arguments)?.named_children().find(|argument| !argument.is(k.comment))?;
        let written = if address.is(k.identifier) { constant_value(address) } else { path_text(address) }?;
        Some(BrowserNavigation { path: app_path(&written)?.into(), line: index.line(call) })
    };
    index.of(k.call_expression).filter_map(opened).collect()
}

/// A string or a template as it is written, each hole as `${}`. A call or a sum states no path.
///
// port: src/extractors/plugins/javascript/browser-navigations.ts#pathText@361144615263
fn path_text<'t>(node: Node<'t>) -> Option<Text<'t>> {
    if node.is(kinds().string) || (node.is(kinds().template_string) && node.named_child(0).is_none()) {
        return Some(unquoted(node.text()).into());
    }
    node.is(kinds().template_string).then(|| {
        let mut text = String::new();
        for part in node.named_children() {
            if part.is(kinds().template_substitution) {
                text.push_str("${}");
            } else if part.is(parts::kinds().string_fragment) {
                text.push_str(part.text());
            } else if part.is(parts::kinds().escape_sequence) {
                text.push_str(part.text().strip_prefix('\\').unwrap_or_default());
            }
        }
        text.into()
    })
}

/// The path of the application that an address names, with `{}` for a segment that has a hole and without the query. Another
/// host, a relative address and a lone hole name none.
///
// port: src/extractors/plugins/javascript/browser-navigations.ts#appPath@c34378946ad8
// port: src/extractors/plugins/javascript/browser-navigations.ts#LOCAL_HOST@449752720c8e
fn app_path(written: &str) -> Option<String> {
    let written = trim(written);
    let local = js_regex!(r"^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?(?=\/|$)", "i");
    let path = match local.exec(written, 0).map(|host| &written[host.end()..]) {
        Some("") => "/",
        Some(path) => path,
        None => written.strip_prefix("${}").filter(|path| path.starts_with('/')).unwrap_or(written),
    };
    if !path.starts_with('/') || path.starts_with("//") {
        return None;
    }
    let path = path.split(['?', '#']).next().unwrap_or_default();
    Some(path.split('/').map(|segment| if segment.contains("${}") { "{}" } else { segment }).collect::<Vec<_>>().join("/"))
}

/// What a `const` holds: the nearest one of the name before the call, in a block around it or in the module.
///
// port: src/extractors/plugins/javascript/browser-navigations.ts#constantValue@5bd7ec877fd2
// port: src/extractors/plugins/javascript/browser-navigations.ts#SCOPES@34001425c548
fn constant_value<'t>(name: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    for scope in name.around().filter(|scope| scope.is_one_of(&[k.program, k.statement_block])) {
        for statement in scope.named_children().take_while(|statement| statement.start() < name.start()) {
            let is_exported = statement.is(k.export_statement);
            let declaration = if is_exported { statement.named_children().find(|child| child.is(k.lexical_declaration)) } else { Some(statement) };
            let Some(declaration) = declaration.filter(|found| found.is(k.lexical_declaration) && found.text().starts_with("const")) else { continue };
            let mut bound = declaration.named_children().filter(|child| child.is(k.variable_declarator));
            if let Some(bound) = bound.find(|declarator| declarator.text_of(f.name) == Some(name.text())) {
                return bound.child(f.value).and_then(path_text);
            }
        }
    }
    None
}
