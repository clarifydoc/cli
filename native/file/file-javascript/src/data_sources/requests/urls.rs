//! The address that an argument stands for.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;
use model::{is_space, trim, without_space};

use super::names::{address_of, declared_param_in_scope, declares_param, function_with_param, is_address, is_const, url_object_path, value_of, written_before};
use super::templates::{filled, with_values_spliced};
use super::{literal_string, object_prop_value, ResolvedUrl, EXTRACTED, INFERRED};
use crate::index::Index;
use crate::node_utils::awaited_call;
use crate::records::Text;
use crate::shared::node_helpers::{enclosing_function_node, is_function, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

mod types {
    file_tree::kinds! {
        crate::family();
        kinds: literal_type, union_type;
        fields: ;
    }
}

/// How many values that names hold are written in place of the names, one within the other.
const MOST_INLINE: u32 = 4;

/// How many arguments are followed, one from the other.
const MOST_FOLLOWED: u32 = 200;

/// An argument that is being read.
struct Followed<'a> {
    node: usize,
    inline: u32,
    depth: u32,
    from: Option<&'a Followed<'a>>,
}

/// Reads addresses. How many names it has gone through is known here, for a value can be made of itself.
#[derive(Clone, Copy)]
pub struct Urls<'a, 't> {
    index: &'a Index<'t>,
    inline: u32,
    from: Option<&'a Followed<'a>>,
}

/// Each run of white space as one space, and none around the text.
pub fn one_line<'t>(text: &'t str) -> Text<'t> {
    let text = trim(text);
    spaced(text)
}

/// Each run of white space as one space.
pub fn spaced<'t>(text: &'t str) -> Text<'t> {
    let is_plain = !text.contains(|c| is_space(c) && c != ' ') && !text.contains("  ");
    if is_plain {
        text.into()
    } else {
        js_regex!(r"\s+", "g").replace(text, " ").into()
    }
}

/// `/^\$\{[^}]*\}$/`: a hole and nothing else.
pub fn is_hole(text: &str) -> bool {
    text.strip_prefix("${").and_then(|rest| rest.strip_suffix('}')).is_some_and(|name| !name.contains('}'))
}

fn hole<'t>(name: &str) -> Text<'t> {
    format!("${{{name}}}").into()
}

/// The texts, each once, in their order.
pub fn each_once<'t>(texts: impl IntoIterator<Item = Text<'t>>) -> Vec<Text<'t>> {
    let mut seen = LookupSet::new();
    texts.into_iter().filter(|text| seen.insert(text.clone())).collect()
}

/// One address, or the first of several with the others behind it.
fn first_of<'t>(urls: Vec<Text<'t>>, choice: bool) -> Option<ResolvedUrl<'t>> {
    let mut urls = urls.into_iter();
    let url = urls.next()?;
    Some(ResolvedUrl { alternatives: urls.collect(), choice, ..ResolvedUrl::of(url, INFERRED) })
}

fn path_of(url: &str) -> &str {
    url.split('?').next().unwrap_or_default()
}

/// The arms of a choice, read from the last one on. Arms that only differ behind `?` are one path.
#[derive(Default)]
struct Arms<'t> {
    /// What the arms so far come to, while they are one path.
    one: Option<ResolvedUrl<'t>>,
    /// All addresses, the last ones first, when they are more than one path.
    many: Vec<Vec<Text<'t>>>,
}

fn all_of<'t>(resolved: ResolvedUrl<'t>) -> Vec<Text<'t>> {
    std::iter::once(resolved.url).chain(resolved.alternatives).collect()
}

impl<'t> Arms<'t> {
    /// Puts an arm before the others.
    fn put(&mut self, arm: Option<ResolvedUrl<'t>>) {
        let Some(arm) = arm else { return };
        if !self.many.is_empty() {
            return self.many.push(all_of(arm));
        }
        let arms: Vec<ResolvedUrl> = std::iter::once(arm).chain(self.one.take()).collect();
        let is_one_path = {
            let mut paths = arms.iter().flat_map(|arm| std::iter::once(&arm.url).chain(&arm.alternatives)).map(|url| path_of(url));
            let first = paths.next();
            paths.all(|path| Some(path) == first)
        };
        if is_one_path {
            let plain = arms.iter().position(|arm| !arm.url.contains('?')).unwrap_or(0);
            self.one = arms.into_iter().nth(plain).map(|arm| ResolvedUrl { confidence: INFERRED, ..arm });
        } else {
            self.many = arms.into_iter().rev().map(all_of).collect();
        }
    }

    fn whole(self) -> Option<ResolvedUrl<'t>> {
        if self.many.is_empty() {
            self.one
        } else {
            first_of(each_once(self.many.into_iter().rev().flatten()), true)
        }
    }
}

impl<'a, 't> Urls<'a, 't> {
    pub fn of(index: &'a Index<'t>) -> Self {
        Urls { index, inline: 0, from: None }
    }

    /// The address that a node stands for where a request takes one. Nothing for one that leads back to itself.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.resolveUrlArg@a54e7cf97a77
    pub fn resolve(self, node: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let k = kinds();
        let node = node.under(&[k.parenthesized_expression])?;
        if node.is(k.string) {
            return Some(ResolvedUrl::of(strip_quotes(node.text()), EXTRACTED));
        }
        let mut around = std::iter::successors(self.from, |followed| followed.from);
        let depth = self.from.map_or(0, |followed| followed.depth + 1);
        if depth > MOST_FOLLOWED || around.any(|followed| (followed.node, followed.inline) == (node.index(), self.inline)) {
            return None;
        }
        let followed = Followed { node: node.index(), inline: self.inline, depth, from: self.from };
        Urls { from: Some(&followed), ..self }.read(node)
    }

    fn read(self, node: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let (k, f) = (kinds(), fields());
        if node.is(k.await_expression) {
            return self.resolve(awaited_call(self.index, Some(node))?);
        }
        if is_address(node) {
            return self.of_address(node);
        }
        if node.is(k.ternary_expression) {
            return self.of_choice(node);
        }
        if let Some(path) = url_object_path(self.index, node) {
            if path.is(k.identifier) && declared_param_in_scope(path.text(), node) {
                return Some(ResolvedUrl::of(hole(path.text()), INFERRED));
            }
            return self.resolve(path);
        }
        if node.is(k.template_string) {
            return self.of_template(node);
        }
        if node.is(k.identifier) {
            return self.of_name(node);
        }
        if node.is(k.binary_expression) {
            let sum = Some(node).filter(|node| node.text_of(f.operator) == Some("+"))?;
            return self.of_sum(sum).map(ResolvedUrl::written);
        }
        if node.is(k.member_expression) {
            let held = self.held_object_key(node).filter(|_| self.inline < MOST_INLINE);
            let inline = held.and_then(|held| self.inlined().resolve(held));
            return inline.or_else(|| Some(ResolvedUrl::of(hole(&self.inline_held_call(node).unwrap_or_else(|| node.text().into())), INFERRED)));
        }
        if node.is(k.call_expression) {
            return self.signal_value(node).or_else(|| Some(self.of_call(node)));
        }
        None
    }

    fn inlined(self) -> Self {
        Urls { inline: self.inline + 1, ..self }
    }

    /// `new URL(path, base)`: the path, below the base where it does not begin at the root.
    fn of_address(self, node: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let k = kinds();
        let mut given = node.child(fields().arguments)?.named_children();
        let path = self.resolve(given.next()?)?;
        let base = given.next().filter(|_| !js_regex!(r"^(?:\/|[a-z][\w+.-]*:)", "i").test(&*path.url));
        let Some(base) = base.filter(|base| base.is_one_of(&[k.identifier, k.member_expression])) else { return Some(path) };
        let below = path.url.strip_prefix("./").unwrap_or(&path.url);
        Some(ResolvedUrl::of(format!("${{{}}}/{below}", base.text()), INFERRED))
    }

    /// A choice between addresses, whose last arm can be the next choice.
    fn of_choice(self, choice: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let (k, f) = (kinds(), fields());
        let mut firsts = Vec::new();
        let mut open = Some(choice);
        let mut arms = Arms::default();
        while let Some(node) = open {
            if !node.is(k.ternary_expression) {
                arms.put(self.resolve(node));
                break;
            }
            let both = [node.child(f.consequence), node.child(f.alternative)];
            // `${path}?${query}` beside `path`: the path, with or without a query.
            let bare = both.into_iter().flatten().find(|arm| arm.is(k.identifier));
            let is_queried = |bare: &Node| {
                let begins =
                    |arm: Node| arm.text().strip_prefix("`${").and_then(|rest| rest.strip_prefix(bare.text())).is_some_and(|rest| rest.starts_with("}?"));
                both.into_iter().flatten().any(|arm| arm.is(k.template_string) && begins(arm))
            };
            if let Some(bare) = bare.filter(is_queried) {
                let bare = self.resolve(bare);
                if firsts.is_empty() {
                    return bare;
                }
                arms.put(bare);
                break;
            }
            firsts.push(both[0]);
            open = both[1].and_then(|arm| arm.under(&[k.parenthesized_expression]));
        }
        for first in firsts.into_iter().rev() {
            arms.put(first.and_then(|first| self.resolve(first)));
        }
        arms.whole()
    }

    fn of_template(self, node: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let k = kinds();
        let mut several = Vec::new();
        for part in node.named_children().filter(|part| part.is(k.template_substitution)) {
            let name = part.named_child(0).filter(|name| name.is(k.identifier)).map(Node::text);
            several.extend(name.and_then(|name| Some((name, self.local_urls(name, node)?))));
        }
        if let [(several, values)] = several.as_slice() {
            let with = |value: &Text<'t>| {
                filled(node, &|name| if name == *several { Some(value.clone()) } else { self.lookup(name, node).map(|found| found.url) }).into()
            };
            let urls = each_once(values.iter().map(with));
            return first_of(urls, true);
        }
        let head = node.named_child(0).filter(|head| head.is(k.template_substitution) && head.start() == node.start() + 1);
        let head = head.and_then(|head| head.named_child(0)).filter(|head| head.is(k.identifier)).map(Node::text);
        let value = |name: &str| {
            let found = self.lookup(name, node).map(|found| found.url);
            found.or_else(|| self.held_builder_call(name, node).filter(|_| head == Some(name)))
        };
        Some(ResolvedUrl::written(filled(node, &value).into()))
    }

    fn of_name(self, node: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let (index, name) = (self.index, node.text());
        if let Some(urls) = self.local_urls(name, node) {
            return first_of(urls, true);
        }
        if let Some(found) = self.lookup(name, node) {
            return Some(found);
        }
        let Some(value) = value_of(index, name, node) else {
            // The caller fills a parameter, the module that it comes from an imported name.
            let is_open = declared_param_in_scope(name, node) || index.imported_databases().names.contains(name);
            return is_open.then(|| ResolvedUrl::of(hole(name), INFERRED));
        };
        self.resolve(awaited_call(index, Some(value))?)
    }

    /// The call of a function that builds an address, as it is written, for the linker to put in what the function returns.
    fn of_call(self, call: Node<'t>) -> ResolvedUrl<'t> {
        let (k, f) = (kinds(), fields());
        let callee = call.child(f.function).filter(|callee| callee.is(k.member_expression));
        if let Some((callee, head)) = callee.and_then(|callee| Some((callee, self.inline_held_call(callee)?))) {
            let rest = &call.text()[callee.end() - call.start()..];
            return ResolvedUrl::of(one_line(&format!("{head}{rest}")).into_owned(), INFERRED);
        }
        let given = call.child(f.arguments).into_iter().flat_map(Node::named_children).filter(|given| given.is(k.identifier));
        let values = given.filter_map(|name| {
            let bound = address_of(self.index, name.text(), name);
            let bound = bound.filter(|bound| bound.confidence == EXTRACTED && !bound.url.contains("${") && !bound.url.contains(['\'', '"', '`', '\\']));
            let value = match bound {
                Some(bound) => format!("'{}'", bound.url),
                None => self.held_template(name)?,
            };
            Some((name, value))
        });
        ResolvedUrl::of(with_values_spliced(call, values), INFERRED)
    }

    /// What is stored in a signal of Angular that is read: `this.preview()`.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.signalValue@6aab9e4991f4
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.signalValueReadsItself@cd0871bdcfe2
    fn signal_value(self, read: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let (k, f) = (kinds(), fields());
        let callee = read.child_of(f.function, k.member_expression).filter(|callee| callee.child_of(f.object, k.this).is_some())?;
        if read.child(f.arguments)?.named_child(0).is_some() {
            return None;
        }
        let (index, name) = (self.index, callee.text_of(f.property).unwrap_or_default());
        let is_signal = || {
            let made = js_regex::dynamic(&[r"\b", name, r"\s*=\s*signal\s*[<(]"].concat(), "");
            index.text.contains("signal") && made.is_ok_and(|made| made.test(index.text))
        };
        if !index.request_facts().of_name("signal", name, is_signal) {
            return None;
        }
        let set = format!("this.{name}.set");
        let reads = format!("this.{name}(");
        let calls = index.request_facts().signal_calls(index, name).iter();
        let calls = calls.filter(|call| call.text_of(f.function).is_some_and(|callee| without_space(callee) == set));
        let values = calls.filter_map(|call| call.child(f.arguments)?.named_child(0)).filter(|value| !without_space(value.text()).contains(&reads));
        let urls = each_once(values.filter_map(|value| self.resolve(value)).flat_map(all_of));
        first_of(urls, false)
    }

    /// The value of a key of an object that a name of the function holds: `request.url`.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.heldObjectKey@9bfdf74e4b30
    fn held_object_key(self, member: Node<'t>) -> Option<Node<'t>> {
        let (value, property) = self.held_by_object(member)?;
        let object = Some(value).filter(|value| value.is(kinds().object))?;
        enclosing_function_node(self.index, object)?;
        object_prop_value(object, property)
    }

    /// The value of the name before the dot, and the name behind it.
    fn held_by_object(self, member: Node<'t>) -> Option<(Node<'t>, &'t str)> {
        let (k, f) = (kinds(), fields());
        let object = member.child_of(f.object, k.identifier)?;
        let property = member.child(f.property)?;
        let is_sure = !member.text().contains("?.");
        Some((value_of(self.index, object.text(), object).filter(|_| is_sure)?, property.text()))
    }

    /// `request.url` where `request` holds the answer of a call: the call in place of the name.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.inlineHeldCall@2436c739b712
    fn inline_held_call(self, member: Node<'t>) -> Option<Text<'t>> {
        let (value, property) = self.held_by_object(member)?;
        value.is(kinds().call_expression).then(|| format!("{}.{property}", spaced(value.text())).into())
    }

    /// The template that a constant of the same function holds.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.heldTemplate@3da8c1c7468a
    fn held_template(self, name: Node<'t>) -> Option<String> {
        let value = value_of(self.index, name.text(), name).filter(|value| value.is(kinds().template_string))?;
        value.parent().filter(|declarator| is_const(*declarator))?;
        let home = enclosing_function_node(self.index, value)?;
        let is_own = enclosing_function_node(self.index, name).is_some_and(|function| function.index() == home.index());
        let template = is_own.then(|| super::templates::rebuilt(value)).flatten()?;
        Some(String::from_utf16_lossy(&template))
    }

    /// The address that a name holds. One made of a field of the class is read as it is written: the field stays a hole.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.lookupUrl@4025da209b1e
    pub fn lookup(self, name: &str, at: Node<'t>) -> Option<ResolvedUrl<'t>> {
        let k = kinds();
        if self.inline < MOST_INLINE {
            let value = value_of(self.index, name, at).filter(|value| value.is_one_of(&[k.template_string, k.binary_expression]));
            let inline = value.filter(|value| value.text().contains("this.")).and_then(|value| self.inlined().resolve(value));
            if inline.is_some() {
                return inline;
            }
        }
        address_of(self.index, name, at)
    }

    /// The call whose answer a name holds, as a hole.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.heldBuilderCall@c8a9f6b377b8
    fn held_builder_call(self, name: &str, at: Node<'t>) -> Option<Text<'t>> {
        let k = kinds();
        let call = awaited_call(self.index, value_of(self.index, name, at))?;
        call.child(fields().function).filter(|callee| callee.is_one_of(&[k.identifier, k.member_expression]))?;
        Some(hole(&spaced(call.text())))
    }

    /// The addresses that a name of a function can have where it is used: the arms of its choice, what it is given on the way
    /// there, the elements of the list that a loop goes through, the texts that its type names. Nothing for only one.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.localUrls@018160433323
    // port: src/extractors/plugins/javascript/data-sources.ts#MEMBER_HOLE@a7ad9bdf3668
    fn local_urls(self, name: &str, at: Node<'t>) -> Option<Vec<Text<'t>>> {
        let (k, f, index) = (kinds(), fields(), self.index);
        let function = enclosing_function_node(index, at)?;
        let typed = |from: Node<'t>| {
            let mut functions = std::iter::once(from).chain(from.around()).filter(|around| is_function(*around));
            let function = functions.find(|function| declares_param(*function, name))?;
            literal_union_param(function, name).filter(|texts| texts.len() > 1)
        };
        if declares_param(function, name) {
            return typed(function);
        }
        let (mut is_declared, mut is_looped, mut first, mut given) = (false, false, None, Vec::new());
        let mut is_built_up = false;
        for node in written_before(index, name, at) {
            if node.is(k.variable_declarator) {
                is_declared = true;
                first = node.child(f.value);
            } else if node.is(k.assignment_expression) {
                given.extend(node.child(f.right));
            } else if node.is(k.augmented_assignment_expression) {
                is_built_up = true;
            } else if node.end() > at.start() {
                let mut list = node.child(f.right);
                if let Some(name) = list.filter(|list| list.is(k.identifier)) {
                    list = value_of(index, name.text(), name);
                }
                let arms = list.filter(|list| list.is(k.ternary_expression)).map(|list| vec![list.child(f.consequence), list.child(f.alternative)]);
                let lists = arms.unwrap_or_else(|| vec![list]);
                if lists.iter().all(|list| list.is_some_and(|list| list.is(k.array))) {
                    (is_declared, is_looped, first) = (true, true, None);
                    given.extend(lists.into_iter().flatten().flat_map(Node::named_children));
                }
            }
        }
        if !is_declared {
            return typed(function.parent()?);
        }
        if is_built_up {
            return None;
        }
        let first = first.and_then(|first| first.under(&[k.parenthesized_expression, k.as_expression]));
        let values: Vec<Node> = if given.is_empty() {
            first.filter(|first| first.is(k.ternary_expression)).into_iter().collect()
        } else {
            first.into_iter().chain(given).collect()
        };
        let is_one = |url: &Text| !trim(url).is_empty() && (!is_hole(url) || js_regex!(r"^\$\{[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\}$").test(&**url));
        let mut urls = each_once(values.into_iter().flat_map(|value| self.urls_of(value, true)));
        urls.retain(is_one);
        (urls.len() > 1 || (is_looped && urls.len() == 1)).then_some(urls)
    }

    /// What `+` puts together. Nothing where no piece is a text or a call: that is a sum of numbers.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.concatUrl@8fbe15cfa3c9
    pub fn of_sum(self, sum: Node<'t>) -> Option<Text<'t>> {
        let (k, f, index) = (kinds(), fields(), self.index);
        let mut pieces = Vec::new();
        let mut open = vec![sum];
        while let Some(node) = open.pop() {
            if node.is(k.binary_expression) && node.text_of(f.operator) == Some("+") {
                open.extend([node.child(f.right), node.child(f.left)].into_iter().flatten());
            } else if let Some(inner) = node.is(k.parenthesized_expression).then(|| node.named_child(0)).flatten() {
                open.push(inner);
            } else {
                pieces.push(node);
            }
        }
        let is_text = |node: Node| node.is_one_of(&[k.string, k.template_string]);
        let value = |piece: Node<'t>| piece.is(k.identifier).then(|| value_of(index, piece.text(), piece)).flatten();
        let written = |piece: Node<'t>| {
            if piece.is(k.string) {
                strip_quotes(piece.text()).into()
            } else {
                filled(piece, &|name| self.lookup(name, piece).map(|found| found.url))
            }
        };
        let query = |at: usize, piece: Node<'t>| if at == 0 { None } else { query_or_nothing(value(piece)?) };
        let is_called = |piece: Node<'t>| piece.is(k.call_expression) || value(piece).is_some_and(|value| value.is(k.call_expression));
        if !pieces.iter().enumerate().any(|(at, piece)| is_text(*piece) || is_called(*piece) || query(at, *piece).is_some()) {
            return None;
        }
        let mut url = String::new();
        for (at, piece) in pieces.into_iter().enumerate() {
            if let Some(text) = query(at, piece).or(Some(piece).filter(|piece| is_text(*piece))) {
                url.push_str(&written(text));
            } else if let Some(found) = piece.is(k.identifier).then(|| self.lookup(piece.text(), piece)).flatten() {
                url.push_str(&found.url);
            } else {
                let held = value(piece).filter(|value| value.is(k.call_expression)).unwrap_or(piece);
                url.push_str(&hole(&spaced(held.text())));
            }
        }
        Some(url.into())
    }

    /// The addresses that a value of a request can be.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.urlsOf@d19016ea34b2
    pub fn urls_of(self, value: Node<'t>, members: bool) -> Vec<Text<'t>> {
        let (k, f) = (kinds(), fields());
        let mut urls = Vec::new();
        let mut open = vec![value];
        while let Some(node) = open.pop() {
            let Some(node) = node.under(&[k.parenthesized_expression, k.as_expression, k.non_null_expression]) else { continue };
            if node.is(k.ternary_expression) {
                open.extend([node.child(f.alternative), node.child(f.consequence)].into_iter().flatten());
            } else if members && node.is(k.member_expression) && js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$").test(node.text()) {
                urls.push(hole(node.text()));
            } else if node.is(k.template_string) {
                urls.push(filled(node, &|name| self.lookup(name, node).map(|found| found.url)).into());
            } else if node.is(k.identifier) {
                urls.push(self.lookup(node.text(), node).map_or_else(|| hole(node.text()), |found| found.url));
            } else if node.is(k.binary_expression) {
                urls.extend(self.of_sum(node).filter(|url| !url.is_empty()));
            } else {
                urls.extend(literal_string(self.index, Some(node)));
            }
        }
        urls
    }

    /// The addresses that a key of an object holds. One that is only named stays a hole.
    ///
    // port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.descriptorUrls@5c0d9a8a9aff
    pub fn of_key(self, object: Node<'t>, key: &'static str) -> Vec<Text<'t>> {
        if let Some(value) = object_prop_value(object, key) {
            return each_once(self.urls_of(value, false));
        }
        let short = object.named_children().find(|part| part.is(kinds().shorthand_property_identifier) && part.text() == key);
        short.map(|short| self.lookup(key, short).map_or_else(|| hole(key), |found| found.url)).into_iter().collect()
    }
}

/// The query of `season ? "?season=1" : ""`: a choice between one and nothing.
fn query_or_nothing<'t>(value: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let text = |arm: Node<'t>| {
        if arm.is(k.string) {
            Some(strip_quotes(arm.text()))
        } else {
            arm.text().strip_prefix('`').filter(|_| arm.is(k.template_string)).map(|text| text.strip_suffix('`').unwrap_or(text))
        }
    };
    let arms = [value.child(f.consequence), value.child(f.alternative)].map(|arm| Some((arm?, text(arm?)?)));
    let [Some(one), Some(other)] = arms.map(|arm| arm.filter(|_| value.is(k.ternary_expression))) else { return None };
    let is_query = |text: &str| text.starts_with(['?', '&']);
    if is_query(one.1) {
        other.1.is_empty().then_some(one.0)
    } else {
        (is_query(other.1) && one.1.is_empty()).then_some(other.0)
    }
}

/// The texts that the type of a parameter names: `kind: "club" | "league"`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#literalUnionParam@e04fe37db7a4
fn literal_union_param<'t>(function: Node<'t>, name: &str) -> Option<Vec<Text<'t>>> {
    let (k, f, t) = (kinds(), fields(), types::kinds());
    let mut parameters = function.child(f.parameters)?.named_children().filter(|parameter| parameter.is_one_of(&[k.required_parameter, k.optional_parameter]));
    let parameter = parameters.find(|parameter| parameter.text_of(f.pattern) == Some(name))?;
    let mut open = vec![parameter.child(f.type_name)?.named_child(0).filter(|of| of.is(t.union_type))?];
    let mut texts = Vec::new();
    while let Some(of) = open.pop() {
        if of.is(t.union_type) {
            let from = open.len();
            open.extend(of.named_children());
            open[from..].reverse();
        } else {
            let text = Some(of).filter(|of| of.is(t.literal_type))?.named_child(0).filter(|text| text.is(k.string))?;
            texts.push(strip_quotes(text.text()).into());
        }
    }
    Some(texts)
}

/// Whether an address begins with a hole that a function around takes as its parameter.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isParamHole@6084a376a474
pub fn is_param_hole(url: &str, at: Node<'_>) -> bool {
    let name = js_regex!(r"^\$\{([A-Za-z_$][\w$]*)\}").first_group(url);
    name.is_some_and(|name| function_with_param(name, at).is_some())
}
