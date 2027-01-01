//! Calls that are given a path: `createFetchHandler("system.status", "/system/status")`.
//!
//! The function that is called builds its request from the address it is given. Its own request then has a hole, and the
//! linker puts the text of each of these calls there.

use std::cell::OnceCell;

use file_core::docs::one_spaced;
use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::index::Index;
use crate::records::{PathCall, Text};
use crate::shared::node_helpers::{enclosing_function_node, param_names, strip_quotes, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// Functions whose texts are labels and keys, never paths: of translation, of the page, of stores, of events and of tests.
// port: src/extractors/plugins/javascript/path-arg-calls.ts#LABEL_CALLEE@e7ded5004e3f
#[rustfmt::skip]
const LABEL_CALLEE: &[&str] = &[
    "t", "$t", "tc", "i18n", "translate", "trans", "gettext", "trace", "warning", "print", "println", "emit", "on", "once", "off",
    "addListener", "addEventListener", "removeEventListener", "getElementById", "querySelector", "querySelectorAll", "closest", "getItem",
    "setItem", "removeItem", "describe", "it", "expect", "use", "dispatch", "commit", "getAttribute", "setAttribute", "createElement",
    "toggle", "contains", "require", "import",
];

/// The members that the values of the language have themselves.
// port: src/extractors/plugins/javascript/manifest.ts#JS_BUILTIN_MEMBERS@89d33ae9791f
// port: src/extractors/shared/call-graph.ts#NOISE_CALLS@07c74076f79d
#[rustfmt::skip]
const BUILTIN_MEMBERS: &[&str] = &[
    "then", "catch", "finally", "json", "text", "blob", "arrayBuffer", "formData", "send", "status", "end", "log", "warn", "error", "info",
    "debug", "toString", "valueOf", "toJSON", "push", "pop", "shift", "unshift", "map", "filter", "reduce", "forEach", "find", "some",
    "every", "keys", "values", "entries", "join", "split", "trim", "replace", "parseInt", "parseFloat", "stringify", "parse",
    "add", "delete", "has", "get", "set", "clear", "slice", "splice", "concat", "reduceRight", "findIndex", "findLast", "findLastIndex",
    "includes", "indexOf", "lastIndexOf", "flat", "flatMap", "fill", "sort", "reverse", "at", "copyWithin", "toUpperCase", "toLowerCase",
    "toLocaleUpperCase", "toLocaleLowerCase", "charAt", "charCodeAt", "codePointAt", "normalize", "trimStart", "trimEnd", "padStart",
    "padEnd", "startsWith", "endsWith", "replaceAll", "match", "matchAll", "search", "substring", "substr", "repeat", "localeCompare",
    "toLocaleString", "hasOwnProperty", "bind", "call", "apply", "assign", "freeze", "next", "test", "exec", "getTime", "toISOString",
    "toFixed", "toPrecision", "useState", "useEffect", "useMemo", "useCallback", "useRef", "useContext", "useReducer", "useLayoutEffect",
    "useId", "useTransition",
];

/// Clients and their verbs, which send a request themselves and are given no address for another one.
// port: src/extractors/plugins/javascript/path-arg-calls.ts#NOT_A_FACTORY@cef6731f3c49
const NOT_A_FACTORY: &[&str] = &["fetch", "axios", "get", "post", "put", "patch", "delete", "del", "request", "ajax", "require", "import"];

/// `/tag`, `/system/status`, `api/v1/x`, `.well-known/x`, `${API_BASE}/x`, `${this.baseUrl}download/x`: a path and not a word.
// port: src/extractors/plugins/javascript/path-arg-calls.ts#PATH_SHAPED@f85220d6f18a
fn is_path(text: &str) -> bool {
    js_regex!(r"^(?:\/[\w-]|[.]?[\w-]+\/|\$\{[\w$.]+\}\/[\w-]|\$\{this\.[\w$]+\}[\w-]+\/)").test(text)
}

// port: src/extractors/plugins/javascript/path-arg-calls.ts#VERB@69d0b94b276e
fn is_verb(text: &str) -> bool {
    js_regex!(r"^(?:get|post|put|patch|delete|head|options)$", "i").test(text)
}

/// Whether some call of a text may be one of these: an argument begins as a path does, is one word, or has the name of an address.
// port: src/extractors/plugins/javascript/path-arg-calls.ts#PATH_ARGUMENT@cf278ee34b56
// port: src/extractors/plugins/javascript/path-arg-calls.ts#BARE_ARGUMENT@523046edd601
// port: src/extractors/plugins/javascript/path-arg-calls.ts#FORWARD_GATE@dc7a87645f90
fn may_give_path(text: &str) -> bool {
    js_regex!(r#"[(,]\s*(?:['"`](?:\/[\w-]|[.]?[\w-]+\/)|`\$\{[\w$.]+\}(?:\/[\w-]|[\w-]+\/))"#).test(text)
        || js_regex!(r#"[(,]\s*['"`][A-Za-z][\w-]*['"`]\s*[,)]"#).test(text)
        || js_regex!(r"\b(?:url|uri|path|endpoint|route|href|\w+(?:Url|Uri|Path))\b\s*[,)]").test(text)
}

/// The calls that give a function of the project a path, or a word that may be one.
///
// port: src/extractors/plugins/javascript/path-arg-calls.ts#extractPathArgCalls@0f1cdf8586f8
// port: src/extractors/plugins/javascript/path-arg-calls.ts#BARE_WORD@f57e18666c8b
// port: src/extractors/plugins/javascript/path-arg-calls.ts#OBJECT_METHOD@eebb5e069627
// port: src/extractors/plugins/javascript/path-arg-calls.ts#CLIENT_RECEIVER@f2521766b67e
pub fn extract_path_arg_calls<'t>(index: &Index<'t>) -> Vec<PathCall<'t>> {
    let url_objects = module_url_objects(index);
    if url_objects.is_empty() && !may_give_path(index.text) {
        return Vec::new();
    }
    let reader = Reader { index, url_objects, declared: OnceCell::new(), bindings: OnceCell::new() };
    index.of(kinds().call_expression).filter_map(|call| reader.call(call)).collect()
}

struct Reader<'i, 't> {
    index: &'i Index<'t>,
    url_objects: LookupMap<&'t str, LookupSet<&'t str>>,
    declared: OnceCell<Declared<'t>>,
    bindings: OnceCell<LookupSet<&'t str>>,
}

/// The names that the file declares with a value or without.
#[derive(Default)]
struct Declared<'t> {
    /// All that bind a name, in the order of the text.
    by_name: LookupMap<&'t str, Vec<Declarator<'t>>>,
    /// The constants that stand in a function itself and not in one inside it, by the function.
    constants: LookupMap<(usize, &'t str), Vec<Node<'t>>>,
}

#[derive(Clone, Copy)]
struct Declarator<'t> {
    node: Node<'t>,
    /// The function that it is a constant of.
    constant_of: Option<usize>,
}

impl<'t> Declared<'t> {
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#ownConsts@a620bce05858
    fn of(index: &Index<'t>) -> Self {
        let mut declared = Self::default();
        for node in index.of(kinds().variable_declarator) {
            let Some(name) = node.text_of(fields().name) else { continue };
            let is_constant = node.parent().and_then(|declaration| declaration.children().next()).is_some_and(|word| word.is_word("const"));
            let constant_of = enclosing_function_node(index, node).filter(|_| is_constant).map(Node::index);
            if let Some(function) = constant_of {
                declared.constants.entry((function, name)).or_default().push(node);
            }
            declared.by_name.entry(name).or_default().push(Declarator { node, constant_of });
        }
        declared
    }

    /// The one declaration of a name in a function and in those inside it.
    fn only(&self, function: Node<'t>, name: &str) -> Option<Declarator<'t>> {
        let all = self.by_name.get(name)?;
        let from = all.partition_point(|declarator| declarator.node.index() < function.index());
        let within = &all[from..];
        let ends = |at: usize| within.get(at).is_none_or(|declarator| declarator.node.index() >= function.end_index());
        within.first().filter(|_| !ends(0) && ends(1)).copied()
    }
}

/// What a call gives at one place.
struct Argument<'t> {
    node: Node<'t>,
    text: Option<Text<'t>>,
    /// The other addresses that the place can hold.
    others: Option<Vec<Text<'t>>>,
}

impl<'t> Reader<'_, 't> {
    fn call(&self, call: Node<'t>) -> Option<PathCall<'t>> {
        let (k, f) = (kinds(), fields());
        let function = call.child(f.function)?;
        let member = Some(function).filter(|function| function.is(k.member_expression));
        let callee = if function.is(k.identifier) { function.text() } else { member?.text_of(f.property)? };
        let object = member.and_then(|member| member.child(f.object));
        // `fetch(…)`, `axios.get(…)` and `http.post(…)` are requests. `signedUrlService.fetch(url)` is a method of that object.
        let receiver = object.filter(|object| {
            js_regex!(r"^(?:fetch|request)$", "i").test(callee)
                && object.is(k.identifier)
                && !js_regex!(r"^(?:\$|jQuery|axios|https?|api|apiClient|client|request|ky|got|this|window|globalThis|self)$", "i").test(object.text())
        });
        if callee.is_empty() || (receiver.is_none() && NOT_A_FACTORY.contains(&&*callee.to_lowercase())) {
            return None;
        }
        let mut arguments = self.arguments(call);
        let texts = || arguments.iter().filter_map(|argument| argument.text.as_deref());
        let gives_path = texts().any(|text| is_path(text) || js_regex!(r"^\$\{[\w$]+(?:\.[\w$]+)?\}$").test(text));
        let is_word = |text: &str| js_regex!(r"^[A-Za-z][\w-]*$").test(text) && !is_verb(text);
        if !gives_path && !(texts().any(is_word) && self.may_take_word(function, object, callee)) {
            return None;
        }
        for argument in &mut arguments {
            let written = argument.text.as_deref().filter(|text| !text.is_empty() && argument.node.is(k.identifier));
            if let Some(mut choices) = written.and_then(|written| self.choices(call, written)) {
                argument.text = Some(choices.remove(0));
                argument.others = Some(choices);
            }
        }
        // The verb that the options state, or one that is given by itself: `_fetch("POST", url)`.
        let options = arguments.iter().find(|argument| argument.node.is(k.object));
        let given = || arguments.iter().filter_map(|argument| argument.text.as_deref()).find(|text| is_verb(text)).map(|verb| verb.to_uppercase());
        let method = options.and_then(|options| method_of(options.node)).or_else(given);
        let has_others = arguments.iter().any(|argument| argument.others.is_some());
        let (args, others): (Vec<_>, Vec<_>) = arguments.into_iter().map(|argument| (argument.text, argument.others)).unzip();
        Some(PathCall {
            callee: callee.into(),
            args,
            arg_alternatives: if has_others { others } else { Vec::new() },
            line: self.index.line(call),
            method: method.map(Text::Owned),
            receiver: receiver.map(|object| object.text().into()),
            bare: !gives_path,
        })
    }

    fn arguments(&self, call: Node<'t>) -> Vec<Argument<'t>> {
        let k = kinds();
        let given: Vec<Node> = call.child(fields().arguments).into_iter().flat_map(Node::named_children).filter(|argument| !argument.is(k.comment)).collect();
        // A parameter that is handed on is a hole, which the calls of this function fill.
        let handed_on = if given.iter().any(|argument| argument.is(k.identifier)) { self.url_params_of(call) } else { Vec::new() };
        let text_of = |argument: Node<'t>| {
            if argument.is(k.identifier) {
                let name = argument.text();
                return if handed_on.iter().any(|param| param == name) { Some(format!("${{{name}}}").into()) } else { self.local_url(call, name) };
            }
            literal_arg(argument).map(Text::Borrowed).or_else(|| self.url_member(argument))
        };
        given.into_iter().map(|node| Argument { node, text: text_of(node), others: None }).collect()
    }

    /// The parameters of the function around a call that are named as an address.
    ///
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#urlParamsOf@93f3b889ae08
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#URL_PARAM@621f1dbb2ea1
    fn url_params_of(&self, call: Node<'t>) -> Vec<Text<'t>> {
        let mut names = enclosing_function_node(self.index, call).map_or_else(Vec::new, |function| param_names(self.index, function));
        names.retain(|name| js_regex!(r"^(?:url|uri|path|endpoint|route|href|\w+(?:Url|Uri|Path|Endpoint))$").test(&**name));
        names
    }

    fn declared(&self) -> &Declared<'t> {
        self.declared.get_or_init(|| Declared::of(self.index))
    }

    /// The address that a constant of the function around a call holds, as it is written: a template, or a sum with a string or
    /// a template in it, whose other parts are holes.
    ///
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#localUrl@08db6c0b84ab
    fn local_url(&self, call: Node<'t>, name: &'t str) -> Option<Text<'t>> {
        let function = enclosing_function_node(self.index, call)?;
        let declared = self.declared().constants.get(&(function.index(), name))?;
        let value = declared.iter().rfind(|declarator| declarator.start() <= call.start())?.child(fields().value)?;
        let parts = parts_of_sum(value);
        if !parts.iter().any(|part| part.is_one_of(&[kinds().string, kinds().template_string])) {
            return None;
        }
        let mut url = String::new();
        for part in parts {
            match literal_arg(part) {
                Some(text) => url.push_str(text),
                None => url.extend(["${", &*one_spaced(part.text()), "}"]),
            }
        }
        // A hole that names a plain text of the same function is that text.
        let filled = js_regex!(r"\$\{([A-Za-z_$][\w$]*)\}", "g")
            .replace_with(&*url, |hole| self.local_string(function, call, hole.get(1).unwrap_or_default()).unwrap_or(hole.as_str()).to_string());
        Some(filled.into())
    }

    /// The text of a constant of a function that is declared before a call and nowhere else in the function.
    ///
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#localString@c0b4b7fe3ab5
    fn local_string(&self, function: Node<'t>, call: Node<'t>, name: &str) -> Option<&'t str> {
        let declarator = self.declared().only(function, name)?;
        let is_before = declarator.constant_of == Some(function.index()) && declarator.node.start() < call.start();
        let value = declarator.node.child(fields().value).filter(|_| is_before)?;
        let is_plain = value.is(kinds().string) || (value.is(kinds().template_string) && !value.text().contains("${"));
        is_plain.then(|| strip_quotes(value.text()))
    }

    /// The addresses that an address with one open hole stands for, where the hole is a constant that a condition gives one of
    /// several texts or members: `const kind = isHome ? Kind.Club : "player"`. What stands behind a `?` picks no route.
    ///
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#choiceUrls@559b80ab98cd
    fn choices(&self, call: Node<'t>, url: &str) -> Option<Vec<Text<'t>>> {
        let function = enclosing_function_node(self.index, call)?;
        let path = url.split('?').next().unwrap_or_default();
        let mut names: Vec<&str> = Vec::new();
        for hole in js_regex!(r"\$\{([A-Za-z_$][\w$]*)\}", "g").match_all(path) {
            let name = hole.get(1).unwrap_or_default();
            if !names.contains(&name) {
                names.push(name);
            }
        }
        let mut found = names.into_iter().filter_map(|name| {
            let declarator = self.declared().only(function, name)?;
            let is_before = declarator.constant_of == Some(function.index()) && declarator.node.start() <= call.start();
            let value = declarator.node.child_of(fields().value, kinds().ternary_expression).filter(|_| is_before)?;
            texts_of_choice(value).filter(|texts| texts.len() > 1).map(|texts| (name, texts))
        });
        let (name, texts) = found.next()?;
        if found.next().is_some() {
            return None;
        }
        let hole = format!("${{{name}}}");
        Some(texts.into_iter().map(|text| url.replace(&hole, &text).into()).collect())
    }

    /// `routes.clubImport` of an object of addresses, as a hole that is filled where the values of modules are known.
    ///
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#urlMember@7fcec0bd8104
    fn url_member(&self, node: Node<'t>) -> Option<Text<'t>> {
        let object = Some(node).filter(|node| node.is(kinds().member_expression))?.child_of(fields().object, kinds().identifier)?;
        let key = node.text_of(fields().property)?;
        self.url_objects.get(object.text()).filter(|keys| keys.contains(key)).map(|_| format!("${{{}}}", node.text()).into())
    }

    /// Whether a word that is given to a function may be a path: the module has the function, or the object that it is a method
    /// of, from the project. `el.closest("x")` and `map.get("k")` are given a word.
    ///
    // port: src/extractors/plugins/javascript/path-arg-calls.ts#bareCallee@9243410fbb9f
    fn may_take_word(&self, function: Node<'t>, object: Option<Node<'t>>, callee: &str) -> bool {
        if LABEL_CALLEE.contains(&callee) || BUILTIN_MEMBERS.contains(&callee) {
            return false;
        }
        let is_bound = |name: &str| self.bindings.get_or_init(|| module_bindings(self.index)).contains(name);
        if function.is(kinds().identifier) {
            return is_bound(callee);
        }
        object.is_some_and(|object| object.is(kinds().this) || (object.is(kinds().identifier) && is_bound(object.text())))
    }
}

/// The parts of `a + b + c`, from the left.
fn parts_of_sum(sum: Node<'_>) -> Vec<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let (mut open, mut parts) = (vec![sum], Vec::new());
    while let Some(part) = open.pop() {
        if part.is(k.binary_expression) && part.text_of(f.operator) == Some("+") {
            open.extend(part.child(f.right));
            open.extend(part.child(f.left));
        } else {
            parts.push(part);
        }
    }
    parts
}

/// The texts that a condition chooses from, a member as a hole. Nothing where it may give anything else.
fn texts_of_choice(choice: Node<'_>) -> Option<Vec<Text<'_>>> {
    let (k, f) = (kinds(), fields());
    let (mut open, mut texts): (_, Vec<Text>) = (vec![choice], Vec::new());
    while let Some(arm) = open.pop() {
        if arm.is(k.parenthesized_expression) {
            open.push(arm.named_child(0)?);
        } else if arm.is(k.ternary_expression) {
            open.extend([arm.child(f.alternative)?, arm.child(f.consequence)?]);
        } else if arm.is(k.string) {
            let text = strip_quotes(arm.text());
            if !texts.iter().any(|known| known == text) {
                texts.push(text.into());
            }
        } else if arm.is(k.member_expression) && js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$").test(arm.text()) {
            texts.push(format!("${{{}}}", arm.text()).into());
        } else {
            return None;
        }
    }
    Some(texts)
}

/// The text of a string, and of a template as it is written.
///
// port: src/extractors/plugins/javascript/path-arg-calls.ts#literalArg@7e2cbe94e473
fn literal_arg(node: Node<'_>) -> Option<&str> {
    node.is_one_of(&[kinds().string, kinds().template_string]).then(|| strip_quotes(node.text()))
}

/// The verb that the options of a call state as `method`.
///
// port: src/extractors/plugins/javascript/path-arg-calls.ts#methodOf@919fcd19ce7b
fn method_of(options: Node<'_>) -> Option<String> {
    let mut pairs = options.named_children().filter(|pair| pair.is(kinds().pair));
    let stated = pairs.find(|pair| pair.text_of(fields().key).is_some_and(|key| strip_quotes(key) == "method"))?;
    let verb = strip_quotes(stated.child_of(fields().value, kinds().string)?.text());
    is_verb(verb).then(|| verb.to_uppercase())
}

/// The names that the module declares itself or loads from the project. What a package gives builds no request of the project.
///
// port: src/extractors/plugins/javascript/path-arg-calls.ts#moduleBindings@273466079024
fn module_bindings<'t>(index: &Index<'t>) -> LookupSet<&'t str> {
    let (k, f) = (kinds(), fields());
    let mut names = LookupSet::new();
    let mut add = |pattern: Node<'t>| {
        for kind in [k.identifier, k.shorthand_property_identifier_pattern] {
            index.below(pattern, kind).for_each(|name| {
                names.insert(name.text());
            });
        }
    };
    let declarations = [k.class_declaration, k.function_declaration, k.generator_function_declaration, k.abstract_class_declaration];
    for statement in index.tree.root().named_children() {
        let declared = statement.child(f.declaration).filter(|_| statement.is(k.export_statement)).unwrap_or(statement);
        if declared.is(k.import_statement) {
            let source = unquoted(declared.text_of(f.source).unwrap_or_default());
            if js_regex!(r"^(?:\.|@\/|~|#|src\/)").test(source) {
                declared.named_children().filter(|child| child.is(k.import_clause)).for_each(&mut add);
            }
        } else if declared.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            let declarators = declared.named_children().filter(|child| child.is(k.variable_declarator));
            declarators.filter_map(|declarator| declarator.child(f.name)).for_each(&mut add);
        } else if declared.is_one_of(&declarations) {
            declared.child(f.name).into_iter().for_each(&mut add);
        }
    }
    names
}

/// The objects at the top of the module that hold addresses, and the keys of those: `const routes = { clubImport: "/clubs/import" }`.
///
// port: src/extractors/plugins/javascript/path-arg-calls.ts#moduleUrlObjects@4c1dba672e66
fn module_url_objects<'t>(index: &Index<'t>) -> LookupMap<&'t str, LookupSet<&'t str>> {
    let (k, f) = (kinds(), fields());
    let mut objects = LookupMap::new();
    let declarations = index.tree.root().named_children().filter_map(|statement| {
        let declared =
            if statement.is(k.export_statement) { statement.named_children().find(|child| child.is(k.lexical_declaration)) } else { Some(statement) };
        declared.filter(|declared| declared.is(k.lexical_declaration))
    });
    for declarator in declarations.flat_map(Node::named_children).filter(|child| child.is(k.variable_declarator)) {
        let (Some(object), Some(name)) = (declarator.child_of(f.value, k.object), declarator.child_of(f.name, k.identifier)) else { continue };
        let mut keys = LookupSet::new();
        for pair in object.named_children().filter(|child| child.is(k.pair)) {
            let value = pair.child(f.value).filter(|value| value.is_one_of(&[k.string, k.template_string]));
            // The text behind the opening quote.
            if let (Some(key), true) = (pair.text_of(f.key), value.is_some_and(|value| value.text().get(1..).is_some_and(is_path))) {
                keys.insert(key);
            }
        }
        if !keys.is_empty() {
            objects.insert(name.text(), keys);
        }
    }
    objects
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{json_of, with_tree};

    fn calls(text: &str) -> Vec<String> {
        with_tree(text, |index| extract_path_arg_calls(index).iter().map(json_of).collect())
    }

    #[test]
    fn a_path_is_told_from_a_word() {
        for text in ["/tag", "/system/status", "api/v1/x", ".well/x", "${API_BASE}/x", "${this.baseUrl}download/x"] {
            assert!(is_path(text), "{text}");
        }
        for text in ["tag", "/", "// x", "./x", "${API}x/y", "two words/x"] {
            assert!(!is_path(text), "{text}");
        }
        assert!(is_verb("Get") && !is_verb("getter"));
    }

    #[test]
    fn a_text_is_only_read_where_an_argument_may_be_a_path() {
        for text in ["f('/tag')", "f(1, `${api}/clubs`)", "f('clubs')", "f(clubUrl)", "f(path )"] {
            assert!(may_give_path(text), "{text}");
        }
        assert!(!may_give_path("f(club, 4)"));
        assert!(!may_give_path("f('two words')"));
    }

    #[test]
    fn a_function_is_given_a_path() {
        let text = r#"
            createHandler("league.status", "/league/status");
            send("POST", `${API}/clubs`);
            fetch("/clubs");
            axios.get("/clubs");
            signedLinks.fetch("/clubs/link");
            window.fetch("/clubs/link");
            send("/clubs", { method: "put" });
        "#;
        assert_eq!(
            calls(text),
            [
                r#"{"callee":"createHandler","args":["league.status","/league/status"],"line":2}"#,
                r#"{"callee":"send","args":["POST","${API}/clubs"],"line":3,"method":"POST"}"#,
                r#"{"callee":"fetch","args":["/clubs/link"],"line":6,"receiver":"signedLinks"}"#,
                r#"{"callee":"send","args":["/clubs",null],"line":8,"method":"PUT"}"#,
            ]
        );
    }

    #[test]
    fn a_word_is_given_to_a_function_of_the_project() {
        let text = r#"
            import { ask } from "./ask";
            import { outside } from "transfer-kit";
            const load = (name) => fetch(`/${name}`);
            load("matches"); ask("matches"); this.load("matches");
            load("get"); outside("matches"); t("matches"); el.closest("matches"); map.get("matches");
        "#;
        let line = |callee: &str| format!(r#"{{"callee":"{callee}","args":["matches"],"line":5,"bare":true}}"#);
        assert_eq!(calls(text), [line("load"), line("ask"), line("load")]);
    }

    #[test]
    fn a_name_is_read_where_the_function_around_binds_it() {
        let text = r#"
            const routes = { clubImport: "/clubs/import", title: "Clubs" };
            function one(clubUrl, isHome) {
              const base = "/clubs", path = base + "/" + clubUrl + `/players`;
              const kind = isHome ? Kind.Home : (isHome ? "away" : "neutral");
              const address = `/matches/${kind}/report`;
              send(clubUrl);
              send(path);
              send(address, "PATCH");
              send(routes.clubImport);
              send(routes.title);
              send(kind);
            }
        "#;
        assert_eq!(
            calls(text),
            [
                r#"{"callee":"send","args":["${clubUrl}"],"line":7}"#,
                r#"{"callee":"send","args":["/clubs/${clubUrl}/players"],"line":8}"#,
                concat!(
                    r#"{"callee":"send","args":["/matches/${Kind.Home}/report","PATCH"],"#,
                    r#""argAlternatives":[["/matches/away/report","/matches/neutral/report"],null],"line":9,"method":"PATCH"}"#
                ),
                r#"{"callee":"send","args":["${routes.clubImport}"],"line":10}"#,
            ]
        );
    }
}
