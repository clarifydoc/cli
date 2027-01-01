//! Components of Angular whose template stands in the file: `@Component({ template: '…' })`.

use js_regex::js_regex;
use model::{split_top_level, trim, Split};

use crate::index::Index;
use crate::records::{ElementRequest, InteractiveElement, TemplateNode, Text};
use crate::shared::text_scan::LineStarts;
use crate::template_tree::{build_html_template_tree, resolve_interactive_element_kind, Dialect};

/// Lists, events and values of a template of Angular.
// port: src/extractors/plugins/javascript/angular-template.ts#ANGULAR_DIALECT@86e5d33e9b11
const ANGULAR: Dialect = Dialect {
    is_loop: |attributes| js_regex!(r"\*ngFor\b").test(attributes),
    has_binding: |attributes| js_regex!(r"\([a-zA-Z][\w-]*\)\s*=").test(attributes) || is_two_way(attributes),
    props: properties,
    listeners: None,
    has_blocks: false,
};

// port: src/extractors/plugins/javascript/angular-template.ts#looksAngular@bb5bc62e3739
fn is_angular(text: &str) -> bool {
    js_regex!(r"@Component\s*\(").test(text)
}

/// The template, where it is written in the file and not empty.
// port: src/extractors/plugins/javascript/angular-template.ts#extractInlineTemplate@b5dd7b58d488
fn inline_template(text: &str) -> Option<&str> {
    if !is_angular(text) {
        return None;
    }
    let written = js_regex!(r#"(?:^|[\s,{])template\s*:\s*(?:`([\s\S]*?)`|'([^']*)'|"([^"]*)")"#).exec(text, 0)?;
    written.first_of(1..=3).filter(|template| !template.is_empty())
}

// port: src/extractors/plugins/javascript/angular-template.ts#extractAngularComponentTree@9b33d3774b29
pub fn extract_angular_component_tree<'t>(index: &Index<'t>) -> Vec<TemplateNode<'t>> {
    let Some(template) = inline_template(index.text) else { return Vec::new() };
    build_html_template_tree(template, index.text.find(template).unwrap_or(0), &LineStarts::of(index.text), &ANGULAR)
}

/// The file that the template of a component stands in.
// port: src/extractors/plugins/javascript/angular-template.ts#extractAngularTemplateUrl@4a43568c52a3
// port: src/extractors/plugins/javascript/angular-template.ts#TEMPLATE_URL_RE@c6a19eceb288
pub fn extract_angular_template_url<'t>(index: &Index<'t>) -> Option<Text<'t>> {
    if !is_angular(index.text) {
        return None;
    }
    let url = js_regex!(r#"(?:^|[\s,{])templateUrl\s*:\s*(?:`([^`]*)`|'([^']*)'|"([^"]*)")"#).exec(index.text, 0)?;
    url.first_of(1..=3).map(Text::from)
}

/// The elements with an event or a value bound to them, and the links to screens.
// port: src/extractors/plugins/javascript/angular-template.ts#extractAngularInteractiveElements@0b3d2aeb47f1
// port: src/extractors/plugins/javascript/angular-template.ts#collectAngularInteractive@75c498c42676
// port: src/extractors/plugins/javascript/angular-template.ts#ANGULAR_TAG_RE@706a8db3ba50
// port: src/extractors/plugins/javascript/angular-template.ts#ANGULAR_EVENT_RE@901b5b56bca4
pub fn extract_angular_interactive_elements<'t>(index: &Index<'t>) -> Vec<InteractiveElement<'t>> {
    let Some(template) = inline_template(index.text) else { return Vec::new() };
    let start = index.text.find(template).unwrap_or(0);
    let mut elements = Vec::new();
    for tag in js_regex!(r#"<([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^>'"])*?)\/?>"#, "g").match_all(template) {
        let (name, attributes) = (tag.get(1).unwrap_or_default(), tag.get(2).unwrap_or_default());
        let line = index.line_of(start + tag.start());
        let element = resolve_interactive_element_kind(name);
        for event in js_regex!(r#"\(([a-zA-Z][a-zA-Z0-9]*(?:\.[a-zA-Z0-9]+)*)\)\s*=\s*"([^"]*)""#, "g").match_all(attributes) {
            let mut called = handler_calls(event.get(2).unwrap_or_default()).into_iter();
            elements.push(InteractiveElement {
                element,
                event: ["(", event.get(1).unwrap_or_default(), ")"].concat().into(),
                handler: called.next(),
                calls: called.collect(),
                line,
                component: (element == "custom" && name.contains('-')).then(|| name.into()),
                order: vec![("calls", "handler")],
                ..Default::default()
            });
        }
        if is_two_way(attributes) {
            elements.push(InteractiveElement { element, event: "[(ngModel)]".into(), line, ..Default::default() });
        }
        if let Some(target) = router_link_target(attributes) {
            let request = Some(ElementRequest { method: "GET".into(), target: target.into(), attribute: None });
            elements.push(InteractiveElement { element: "link", event: "click".into(), line, request, ..Default::default() });
        }
    }
    elements
}

fn is_two_way(attributes: &str) -> bool {
    js_regex!(r"\[\(ngModel\)\]").test(attributes)
}

/// `[club]="x"`, `club="Rovers"`, `[(ngModel)]="x"`, and no event.
// port: src/extractors/plugins/javascript/angular-template.ts#extractAngularProps@55acb7485163
fn properties(attributes: &str) -> Vec<String> {
    let written = js_regex!(r"(\[?\(?[a-zA-Z][\w-]*\)?\]?)\s*=", "g").match_all(attributes);
    let named = written.filter_map(|property| {
        let written = property.get(1)?;
        let name = js_regex!(r"[[\]()]", "g").replace(written, "");
        (!written.starts_with('(') && !matches!(&*name, "" | "class" | "style") && !name.starts_with("ng")).then_some(name)
    });
    named.collect()
}

/// The screen that a link names, with `{}` for each part that is known when it runs. A relative one names none.
///
/// ```text
/// routerLink="/clubs"                          /clubs
/// [routerLink]="['/clubs', club.id, 'view']"   /clubs/{}/view
/// ```
// port: src/extractors/plugins/javascript/angular-template.ts#routerLinkTarget@2812ef8bbab9
// port: src/extractors/plugins/javascript/angular-template.ts#splitAngularList@32b49f8ccdf3
fn router_link_target(attributes: &str) -> Option<String> {
    if let Some(plain) = js_regex!(r#"(?:^|\s)routerLink\s*=\s*"([^"]*)""#).first_group(attributes) {
        let path = plain.split(['?', '#']).next().filter(|path| path.starts_with('/'))?;
        return Some(js_regex!(r"\{\{[^}]*\}\}", "g").replace(path, "{}"));
    }
    let bound = js_regex!(r#"\[routerLink\]\s*=\s*"([^"]*)""#).first_group(attributes).map(trim).filter(|bound| !bound.is_empty())?;
    let items = match bound.strip_prefix('[') {
        Some(list) => {
            // A list that nothing closes loses its last sign.
            let end = list.rfind(']').or(list.char_indices().next_back().map(|(last, _)| last));
            split_top_level(&list[..end.unwrap_or(0)], Split { quotes: "'`", trim: true, drop_blank: true, ..Split::default() })
        }
        None => vec![bound],
    };
    let mut path = String::new();
    for (at, item) in items.into_iter().enumerate() {
        let literal = js_regex!(r"^'([^']*)'$|^`([^`$]*)`$").exec(trim(item), 0).and_then(|literal| literal.first_of(1..=2));
        if at == 0 && !literal.is_some_and(|text| text.starts_with('/')) {
            return None;
        }
        let part = literal.map_or("{}", |text| text.trim_matches('/'));
        if !part.is_empty() {
            path.extend(["/", part]);
        }
    }
    Some(if path.is_empty() { "/".to_string() } else { path })
}

/// What an expression calls, in its order: `onClick($event)` is `onClick`, `this.save()` is `save`, and
/// `page.set($event); reload()` is both. What is called in arguments does not count, nor do the methods of the event. A member
/// that is assigned comes behind: it can run code. An expression that names nothing stays as it is.
// port: src/extractors/plugins/javascript/angular-template.ts#handlerCalls@b01b8b2a4688
// port: src/extractors/plugins/javascript/angular-template.ts#TOP_CALLEE@b1827d6218eb
// port: src/extractors/plugins/javascript/angular-template.ts#BARE_CHAIN@dc1b2fac0023
// port: src/extractors/plugins/javascript/angular-template.ts#ASSIGNED@510df2c0b935
fn handler_calls<'t>(expression: &'t str) -> Vec<Text<'t>> {
    let expression = trim(expression);
    if expression.is_empty() {
        return Vec::new();
    }
    if let Some(chain) = js_regex!(r"^(?:this\.)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$").first_group(expression) {
        return vec![chain.into()];
    }
    let (mut calls, mut assigned): (Vec<Text>, Vec<Text>) = (Vec::new(), Vec::new());
    for statement in top_level(&js_regex!(r"\?\.(?=[A-Za-z_$])", "g").replace(expression, ".")).split(';') {
        let is_new = |name: &str, calls: &[Text], assigned: &[Text]| !name.starts_with("$event") && !calls.iter().chain(assigned).any(|known| known == name);
        if let Some(target) = js_regex!(r"^\s*(?:this\.)?([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*=(?![=>])").first_group(statement) {
            let name = target.strip_prefix("this.").unwrap_or(target);
            if is_new(name, &calls, &assigned) {
                assigned.push(name.to_string().into());
            }
        }
        for call in js_regex!(r"(?:^|[^\w$.])((?:this\.)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(", "g").match_all(statement) {
            let chain = call.get(1).unwrap_or_default();
            let name = chain.strip_prefix("this.").unwrap_or(chain);
            if is_new(name, &calls, &assigned) {
                calls.push(name.to_string().into());
            }
        }
    }
    calls.extend(assigned);
    if calls.is_empty() {
        calls.push(expression.into());
    }
    calls
}

/// The text with spaces for its strings and for all that stands in parentheses. Those stay.
// port: src/extractors/plugins/javascript/angular-template.ts#topLevel@fe4b2e9150b9
fn top_level(text: &str) -> String {
    let mut signs = text.chars();
    let mut written = String::with_capacity(text.len());
    let (mut depth, mut quote) = (0, None);
    while let Some(sign) = signs.next() {
        let shown = if quote.is_some() {
            if sign == '\\' {
                signs.next();
                written.push(' ');
            } else if quote == Some(sign) {
                quote = None;
            }
            false
        } else {
            match sign {
                '\'' | '"' | '`' => {
                    quote = Some(sign);
                    false
                }
                '(' => {
                    depth += 1;
                    depth == 1
                }
                ')' => {
                    depth -= 1;
                    depth == 0
                }
                _ => depth <= 0,
            }
        };
        written.push(if shown { sign } else { ' ' });
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_expression_calls_what_stands_at_its_top() {
        assert_eq!(handler_calls(" this.save "), ["save"]);
        assert_eq!(handler_calls("onClick($event)"), ["onClick"]);
        assert_eq!(handler_calls("page.set($event); this.reload(max()); $event.stopPropagation()"), ["page.set", "reload"]);
        assert_eq!(handler_calls("kickoff = today; ok ? save('drop()') : clubs?.sort()"), ["save", "clubs.sort", "kickoff"]);
        assert_eq!(handler_calls("1 + 1"), ["1 + 1"]);
        assert!(handler_calls("  ").is_empty());
    }

    #[test]
    fn a_link_names_a_screen() {
        let target = |attributes: &str| router_link_target(attributes);
        assert_eq!(target(r#" routerLink="/clubs/{{ club.id }}?tab=1""#).as_deref(), Some("/clubs/{}"));
        assert_eq!(target(r#" routerLink="edit""#), None);
        assert_eq!(target(r#" [routerLink]="['/clubs/', club.id, 'view']""#).as_deref(), Some("/clubs/{}/view"));
        assert_eq!(target(r#" [routerLink]="'/clubs'""#).as_deref(), Some("/clubs"));
        assert_eq!(target(r#" [routerLink]="[]""#).as_deref(), Some("/"));
        assert_eq!(target(r#" [routerLink]="[club.id, '/view']""#), None);
    }

    #[test]
    fn properties_are_no_events() {
        assert_eq!(properties(r#" [club]="a" name="b" (sold)="c()" [(ngModel)]="d" [(value)]="e" class="f""#), ["club", "name", "value"]);
    }
}
