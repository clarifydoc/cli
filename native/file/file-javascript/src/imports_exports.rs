//! What a file takes from other modules and what it gives them.

use std::cell::RefCell;
use std::rc::Rc;

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use crate::arg_origins::{first_argument, parts_of};
use crate::block_scope::{binding_scope_at, bound_below_module_at, BindingScope, NameSet};
use crate::commonjs_exports::common_js_export;
use crate::functions_classes::origins::table_entry;
use crate::index::{Index, Names};
use crate::load_time::load_time_names;
use crate::loaded_members::{has_no_arguments, is_import_call};
use crate::mentions::places_of;
use crate::records::{EntryOf, Export, Import, Keyed, Lines, Text};
use crate::shared::node_helpers::{enclosing_function_node, is_function, param_names, strip_quotes};
use crate::shared::process_spawns::spawn_imports;
use crate::syntax::{fields, kinds, Steps};
use crate::wrapped_functions::{exported_function, handler_of, is_function_expression, peel_types, wrapped_default_name, wrapped_function};

type Aliases<'t> = Keyed<'t, Text<'t>>;

fn import<'t>(source: impl Into<Text<'t>>, line: u32) -> Import<'t> {
    Import { line, source: source.into(), ..Import::default() }
}

/// The module that a `require` takes, with what is bound of it.
fn required<'t>(binding: RequireBinding<'t>, line: u32) -> Import<'t> {
    let RequireBinding { source, specifiers, is_default, aliases } = binding;
    Import { specifiers, is_default, aliases, common_js: true, ..import(source, line) }
}

/// The module of a name, with the name that it has there. A default has none.
fn origin<'t>(source: &Text<'t>, aliases: &Aliases<'t>, is_default: bool, name: &Text<'t>) -> (Text<'t>, Text<'t>) {
    let own = aliases.get(name).cloned();
    (source.clone(), own.unwrap_or_else(|| if is_default { "".into() } else { name.clone() }))
}

/// Those of the names that are asked for.
fn aliases_where<'t>(aliases: &Aliases<'t>, holds: impl Fn(&str, &str) -> bool) -> Aliases<'t> {
    aliases.rows().into_iter().filter(|(name, own)| holds(name, own)).cloned().collect()
}

fn is_variable_statement(node: Node) -> bool {
    node.is_one_of(&[kinds().lexical_declaration, kinds().variable_declaration])
}

fn declarators(statement: Node<'_>) -> impl Iterator<Item = Node<'_>> {
    statement.named_children().filter(|child| child.is(kinds().variable_declarator))
}

/// The declaration of an `export`, or the statement itself.
fn declaration_of(statement: Node<'_>) -> Option<Node<'_>> {
    if statement.is(kinds().export_statement) {
        statement.child(fields().declaration)
    } else {
        Some(statement)
    }
}

/// The names that an exported declaration binds. One of `const`, `let` or `var` can bind several, and take a value apart.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#declaredNames@5aa5a90ae39a
fn declared_names(declaration: Node<'_>) -> Vec<&str> {
    let mut names = Vec::new();
    let mut open = vec![declaration];
    while let Some(node) = open.pop() {
        if is_variable_statement(node) {
            declarators(node).filter_map(|declarator| declarator.child(fields().name)).for_each(|name| add_pattern_names(name, &mut names));
        } else if node.is(kinds().ambient_declaration) {
            // `export declare const club: Club`.
            let first = open.len();
            open.extend(node.named_children());
            open[first..].reverse();
        } else {
            names.extend(node.text_of(fields().name).filter(|name| !name.is_empty()));
        }
    }
    names
}

// port: src/extractors/plugins/javascript/imports-exports.ts#collectPatternNames@4ffda03351c1
fn add_pattern_names<'t>(pattern: Node<'t>, names: &mut Vec<&'t str>) {
    let (k, f) = (kinds(), fields());
    let mut open = vec![pattern];
    while let Some(node) = open.pop() {
        if node.is_one_of(&[k.identifier, k.shorthand_property_identifier_pattern]) {
            names.push(node.text());
        } else if node.is(k.pair_pattern) {
            open.extend(node.child(f.value));
        } else if node.is(k.assignment_pattern) {
            open.extend(node.child(f.left));
        } else if node.is_one_of(&[k.object_assignment_pattern, k.rest_pattern, k.object_pattern, k.array_pattern]) {
            let first = open.len();
            open.extend(node.named_children());
            open[first..].reverse();
        }
    }
}

/// An `import` statement with the names that it binds, and its place among the imports.
struct Bound<'t> {
    import: usize,
    names: Vec<&'t str>,
    statement: Node<'t>,
}

/// The names that an `import` statement binds in the file.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#localBindings@d42e8af09f65
fn local_bindings(statement: Node<'_>) -> Vec<&str> {
    let (k, f) = (kinds(), fields());
    let mut names = Vec::new();
    for clause in statement.named_children().filter(|part| part.is(k.import_clause)).flat_map(Node::named_children) {
        if clause.is(k.identifier) {
            names.push(clause.text());
        } else if clause.is(k.named_imports) {
            let specifiers = clause.named_children().filter(|child| child.is(k.import_specifier));
            names.extend(specifiers.filter_map(|specifier| specifier.text_of(f.alias).or_else(|| specifier.text_of(f.name))));
        } else if clause.is(k.namespace_import) {
            names.extend(clause.named_children().filter(|child| child.is(k.identifier)).last().map(Node::text));
        }
    }
    names
}

/// The names that the text says nowhere but in the imports. One in a comment or in a string counts as used, `x.Name` is
/// another one, and JSX uses `React` or the maker that `@jsx` names.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#markUnusedBindings@6a1fa7c3b7e0
fn mark_unused<'t>(text: &'t str, bound: &[Bound<'t>], imports: &mut [Import<'t>]) {
    let mut code = text.to_owned();
    for Bound { statement, .. } in bound {
        // It is found by its text from the start of its line, so another one with the same text before it on the line is taken.
        let from = text[..statement.start()].rfind('\n').map_or(0, |end| end + 1);
        let written = statement.text();
        if let Some(at) = code[from..].find(written) {
            let blank: String = written.bytes().map(|byte| if byte == b'\n' { '\n' } else { ' ' }).collect();
            code.replace_range(from + at..from + at + written.len(), &blank);
        }
    }
    let has_jsx = code.contains("</") || code.contains("/>");
    let pragma = js_regex!(r"@jsx(?:Frag)?\s+([\w$.]+)").first_group(text).and_then(|maker| maker.split('.').next());
    let mentions = places_of(&code, bound.iter().flat_map(|bound| bound.names.iter().copied()));
    let is_used = |name: &str| {
        let is_member = |at: &usize| code[..*at].ends_with('.') && !code[..*at].ends_with("..");
        (name == "React" && has_jsx) || pragma == Some(name) || mentions.get(name).is_some_and(|places| !places.iter().all(is_member))
    };
    for Bound { import, names, .. } in bound {
        imports[*import].unused = names.iter().filter(|name| !is_used(name)).map(|name| Text::Borrowed(*name)).collect();
    }
}

/// All that a file loads. `is_embedded` says that the text is a part of a component file, whose markup uses names too.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.extractImports@5ad826f1d3ed
pub fn extract_imports<'t>(index: &Index<'t>, is_embedded: bool) -> Vec<Import<'t>> {
    let text = index.text;
    let mut imports = Vec::new();
    let bound = collect_imports(index, &mut imports);
    // What is not read while the module loads cannot make it fail to load.
    let is_static = |bound: &&Bound| !imports[bound.import].is_type && !imports[bound.import].dynamic;
    if bound.iter().any(|bound| is_static(&bound)) {
        let read = load_time_names(index);
        let late: Vec<usize> =
            bound.iter().filter(is_static).filter(|bound| !bound.names.iter().any(|name| read.contains(name))).map(|bound| bound.import).collect();
        late.into_iter().for_each(|import| imports[import].late_reads = true);
    }
    if !is_embedded && !bound.is_empty() {
        mark_unused(text, &bound, &mut imports);
    }
    let mut imports = strip_inline_loaders(imports);
    if text.contains("<reference") {
        let references = js_regex!(r#"^[ \t]*\/\/\/\s*<reference\s+path\s*=\s*["']([^"']+)["']"#, "gm");
        for reference in references.match_all(text) {
            let path = reference.get(1).unwrap_or_default();
            let source = if path.starts_with(['.', '/']) { path.into() } else { Text::Owned(["./", path].concat()) };
            imports.push(import(source, index.line_of(reference.start())));
        }
    }
    imports.extend(spawn_imports(index));
    imports
}

// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.collectImports@d12d44ef4614
fn collect_imports<'t>(index: &Index<'t>, imports: &mut Vec<Import<'t>>) -> Vec<Bound<'t>> {
    let k = kinds();
    let (text, root) = (index.text, index.tree.root());
    let mut bound = Vec::new();
    for child in root.named_children() {
        if child.is(k.import_statement) {
            // `import club = require("./club")` of TypeScript.
            if let Some(clause) = child.named_children().find(|part| part.is(k.import_require_clause)) {
                let part = |kind| clause.named_children().find(|part| part.is(kind)).map(Node::text);
                if let (Some(name), Some(path)) = (part(k.identifier), part(k.string)) {
                    let binding =
                        RequireBinding { source: strip_quotes(path).into(), specifiers: vec![name.into()], is_default: true, aliases: Keyed::default() };
                    imports.push(required(binding, index.line(child)));
                }
                continue;
            }
            let names = local_bindings(child);
            if !names.is_empty() {
                bound.push(Bound { import: imports.len(), names, statement: child });
            }
            imports.push(import_statement(index, child));
        } else if is_variable_statement(child) {
            imports.extend(declarators(child).filter_map(|declarator| top_level_require(declarator, index.line(child))));
        } else if child.is(k.expression_statement) {
            let path = child.children().next().and_then(first_quoted_require);
            imports.extend(path.map(|path| Import { common_js: true, ..import(path, index.line(child)) }));
        }
    }
    // An `import()` stands anywhere, mostly where a route loads its page: `component: () => import("./main.vue")`.
    if text.contains("import(") {
        dynamic_imports(index, imports);
    }
    if js_regex!(r"\brequire\s*\(").test(text) {
        if js_regex!(r"\.(?:register|use)\s*\(").test(text) {
            registered_requires(index, imports);
        }
        nested_requires(index, imports);
        // `chain = require("./chain")` as a statement of its own: no `const`, `let` or `var` before the name.
        let may_assign = js_regex!(r"(?:^|[;{(),])[ \t]*(?:[\w$]+|\{[^{}]*\})[ \t]*=[ \t]*require\b", "m").test(text);
        if may_assign && root.is(k.program) {
            for AssignedRequire { assignment, binding } in index.assigned_bindings() {
                let row = required(binding.clone(), index.line(*assignment));
                match imports.iter_mut().find(|known| known.source == row.source && known.common_js && known.specifiers.is_empty()) {
                    Some(known) => {
                        known.specifiers = row.specifiers;
                        known.is_default = row.is_default;
                        if !row.aliases.is_empty() {
                            known.aliases = row.aliases;
                        }
                    }
                    None => imports.push(Import { dynamic: enclosing_function_node(index, *assignment).is_some(), ..row }),
                }
            }
        }
    }
    bound
}

/// Every other `require("module")`: under a condition, in a function, or as part of a chain. A module that is imported already
/// is not told again. In a function it is loaded when the function runs. The names that a function binds to it are the
/// function's alone, so each such statement has a row.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.collectNestedRequires@ff97c0a1a69b
fn nested_requires<'t>(index: &Index<'t>, imports: &mut Vec<Import<'t>>) {
    // Whether an import that loads with the file is known already.
    let mut known: LookupMap<Text<'t>, bool> = LookupMap::new();
    for import in &*imports {
        if !import.dynamic || !known.contains_key(&import.source) {
            known.insert(import.source.clone(), !import.dynamic);
        }
    }
    let mut bound = Vec::new();
    let mut open: Vec<(Node, Option<Node>)> = vec![(index.tree.root(), None)];
    while let Some((node, function)) = open.pop() {
        if let Some((function, own)) =
            function.filter(|_| node.is(kinds().variable_declarator)).and_then(|function| Some((function, local_require_binding(index, node)?)))
        {
            known.entry(own.source.clone()).or_insert(false);
            bound.push(imports.len());
            imports.push(Import { dynamic: true, scope: Some(binding_lines(index, node, function)), ..required(own, index.line(node)) });
            // A value in the pattern may load another one: `const { kick = require("./training").kick } = require("./match")`.
            open.extend(node.child(fields().name).map(|pattern| (pattern, Some(function))));
            continue;
        }
        if let Some(source) = source_of_require(node) {
            let is_loaded = known.get(source).copied();
            if is_loaded.is_none() || (is_loaded == Some(false) && function.is_none()) {
                known.insert(source.into(), function.is_none());
                imports.push(Import { common_js: true, dynamic: function.is_some(), ..import(source, index.line(node)) });
            }
        }
        let inner = if is_function(node) { Some(node) } else { function };
        let first = open.len();
        open.extend(node.named_children().map(|child| (child, inner)));
        open[first..].reverse();
    }
    drop_scope_twins(imports, &bound);
}

/// `server.register(require("./clubs"), { prefix })`, `app.use("/api", require("./routes/api"))`: the module is loaded where it
/// is registered, and has no name.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.collectRegisteredRequires@e9aab3996315
fn registered_requires<'t>(index: &Index<'t>, imports: &mut Vec<Import<'t>>) {
    fn visit<'t>(index: &Index<'t>, argument: Node<'t>, depth: usize, imports: &mut Vec<Import<'t>>) {
        let k = kinds();
        if let Some(source) = source_of_require(argument) {
            imports.push(Import { common_js: true, ..import(source, index.line(argument)) });
        } else if depth < 2 && argument.is_one_of(&[k.object, k.array]) {
            for child in argument.named_children() {
                visit(index, child.child(fields().value).filter(|_| child.is(k.pair)).unwrap_or(child), depth + 1, imports);
            }
        }
    }
    let (k, f) = (kinds(), fields());
    for call in index.of(k.call_expression) {
        let method = call.child_of(f.function, k.member_expression).and_then(|callee| callee.text_of(f.property));
        if matches!(method, Some("register" | "use")) {
            call.child(f.arguments).into_iter().flat_map(Node::named_children).for_each(|argument| visit(index, argument, 0, imports));
        }
    }
}

/// Every `import("module")`, and every place where the result of a loader is bound (`const club = await loadClub()`): the
/// module has that name.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.collectDynamicImports@9c8879950c17
fn dynamic_imports<'t>(index: &Index<'t>, imports: &mut Vec<Import<'t>>) {
    let (k, f) = (kinds(), fields());
    let loaders = index.module_loaders();
    for call in index.of(k.call_expression) {
        let line = index.line(call);
        let row = |source: &'t str, names: Option<DynamicBinding<'t>>| {
            let names = names.unwrap_or_default();
            Import { specifiers: names.specifiers, is_namespace: names.is_namespace, dynamic: true, aliases: names.aliases, ..import(source, line) }
        };
        if is_import_call(call) {
            let Some(path) = call.child(f.arguments).and_then(|arguments| arguments.children().nth(1)).filter(|path| path.is(k.string)) else { continue };
            let source = strip_quotes(path.text());
            // `const ClubPage = lazy(() => import("./ClubPage"))`: the name is that of the default export.
            imports.push(match lazy_binding(call) {
                Some(name) => Import { specifiers: vec![name], is_default: true, ..row(source, None) },
                None => row(source, dynamic_bindings(call)),
            });
        } else if let Some(callee) = call.child_of(f.function, k.identifier) {
            let names = loaders.get(callee.text()).and_then(|source| Some((*source, loader_bindings(call)?)));
            imports.extend(names.map(|(source, names)| row(source, Some(names))));
        }
    }
}

// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.parseImportStatement@a39b5055771d
fn import_statement<'t>(index: &Index<'t>, statement: Node<'t>) -> Import<'t> {
    let (k, f) = (kinds(), fields());
    let mut row = import(statement.text_of(f.source).map_or("", strip_quotes), index.line(statement));
    // The word stands before the names: `import type { Club } from …`.
    let mut behind = statement.children().skip_while(|child| child.text() != "type").skip(1);
    row.is_type = behind.next().is_some_and(|next| next.is_one_of(&[k.import_clause, k.named_imports]));
    for clause in statement.named_children().filter(|part| part.is(k.import_clause)).flat_map(Node::named_children) {
        if clause.is(k.identifier) {
            row.is_default = true;
            row.specifiers.push(clause.text().into());
        } else if clause.is(k.named_imports) {
            for specifier in clause.named_children().filter(|child| child.is(k.import_specifier)) {
                let own = specifier.text_of(f.name).unwrap_or(specifier.text());
                let alias = specifier.text_of(f.alias);
                row.specifiers.push(alias.unwrap_or(own).into());
                if let Some(alias) = alias.filter(|alias| !alias.is_empty() && *alias != own) {
                    row.aliases.stand();
                    row.aliases.set(alias, own.into());
                }
            }
        } else if clause.is(k.namespace_import) {
            row.is_namespace = true;
            let name = clause.child(f.alias).or_else(|| clause.named_children().filter(|child| child.is(k.identifier)).last());
            row.specifiers.extend(name.map(|name| name.text().into()));
        }
    }
    row
}

/// The module that a declarator at the top of a module requires. The line is that of its statement.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.extractRequireCalls@c173937dc0c9
fn top_level_require(declarator: Node<'_>, line: u32) -> Option<Import<'_>> {
    let (k, f) = (kinds(), fields());
    let name = declarator.child(f.name);
    let value = declarator.child(f.value)?;
    // `const relegate = require("./clubs").relegateClub`.
    let plain = name.filter(|name| name.is(k.identifier));
    if let Some(name) = plain.filter(|_| value.is(k.member_expression) && value.text_of(f.property).is_some_and(|member| !member.is_empty())) {
        return required_as(name, value).map(|binding| required(binding, line));
    }
    let mut row = Import { common_js: true, ..import(first_quoted_require(value)?, line) };
    if let Some(name) = plain {
        row.specifiers.push(name.text().into());
        row.is_default = true;
    }
    for part in name.filter(|name| name.is(k.object_pattern)).into_iter().flat_map(Node::named_children) {
        if part.is_one_of(&[k.shorthand_property_identifier_pattern, k.identifier]) {
            row.specifiers.push(part.text().into());
        } else if part.is(k.pair_pattern) {
            // `const { getClub: fetchClub } = require("./api")`: `fetchClub` is the module's `getClub`.
            let alias = part.child(f.value);
            row.specifiers.push(alias.unwrap_or(part).text().into());
            let own = part.child_of(f.key, k.property_identifier).map(Node::text);
            if let (Some(alias), Some(own)) = (alias.filter(|alias| alias.is(k.identifier) && Some(alias.text()) != own), own) {
                row.aliases.stand();
                row.aliases.set(alias.text(), own.into());
            }
        }
    }
    Some(row)
}

/// The path of a `require` whose first argument is one in quotes, whatever stands behind it.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.extractCallImports@cfff4efc634a
fn first_quoted_require(call: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let is_require = call.is(k.call_expression) && call.text_of(f.function) == Some("require");
    let first = call.child(f.arguments).filter(|_| is_require)?.children().nth(1)?;
    first.is(k.string).then(|| strip_quotes(first.text()))
}

/// All that a file gives to others.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.collectExports@fba42795106c
pub fn extract_exports<'t>(index: &Index<'t>) -> Vec<Export<'t>> {
    let (k, f) = (kinds(), fields());
    let mut exports = Vec::new();
    for child in index.tree.root().named_children() {
        let line = index.line(child);
        if child.is(k.expression_statement) {
            let assignment = child.named_child(0);
            // `module.exports = kickoff` is the default, `module.exports = { build }` hands names on.
            match commonjs_default(index, assignment) {
                Some(source_name) => exports.push(Export { name: "default".into(), kind: "default", line, source_name, ..Export::default() }),
                None => commonjs_barrel(index, assignment, line, &mut exports),
            }
        }
        if !child.is(k.export_statement) {
            continue;
        }
        if is_default_export(child) {
            exports.push(default_export(index, child));
            continue;
        }
        if let Some(declaration) = child.child(f.declaration) {
            let kind = declaration_kind(declaration);
            let names = declared_names(declaration);
            // `export const gateway = ClubApi()`: one declarator, the result of a factory.
            let factory_of = if kind == "variable" && names.len() == 1 { factory_result(top_level_initializer(index, names[0])) } else { None };
            exports.extend(names.into_iter().map(|name| Export {
                name: name.into(),
                kind,
                line,
                factory_of: factory_of.map(Text::Borrowed),
                ..Export::default()
            }));
        }
        // `export { x } from "./x"` and `export * from "./y"` say the module that has the name.
        let source = child.text_of(f.source).map(strip_quotes);
        let row = |name: &'t str| Export { name: name.into(), kind: "re-export", line, source: source.map(Text::Borrowed), ..Export::default() };
        for part in child.children() {
            if part.is(k.export_clause) {
                handed_on(index, part, &row, &mut exports);
            } else if part.is(k.namespace_export) && source.is_some() {
                // `export * as league from "./y"`: the name stands for the whole module.
                let name = part.named_children().filter(|name| name.is_one_of(&[k.identifier, k.string])).last();
                exports.extend(name.map(|name| Export { source_name: Some("*".into()), ..row(strip_quotes(name.text())) }));
            } else if part.is_word("*") && source.is_some() {
                exports.push(row("*"));
            }
        }
    }
    exports
}

/// The names in the brackets of an `export`.
fn handed_on<'t>(index: &Index<'t>, clause: Node<'t>, row: &impl Fn(&'t str) -> Export<'t>, exports: &mut Vec<Export<'t>>) {
    let (k, f) = (kinds(), fields());
    let mut parts = clause.children().peekable();
    while let Some(part) = parts.next() {
        if !part.is(k.export_specifier) {
            continue;
        }
        let own = part.text_of(f.name).unwrap_or(part.text());
        // A reserved word as the new name (`export { del as delete }`) is an error behind it, whose last word is the name.
        let reserved = parts.peek().filter(|next| next.is_error()).and_then(|error| {
            let mut words = error.children();
            let (first, second) = (words.next()?, words.next()?);
            (first.is_word("as") && words.next().is_none()).then(|| second.text())
        });
        let alias = part.text_of(f.alias).or(reserved);
        let mut export = row(alias.unwrap_or(own));
        if let Some(alias) = alias.filter(|alias| !alias.is_empty() && *alias != own) {
            export.source_name = if export.source.is_some() {
                Some(own.into())
            } else if alias == "default" {
                // `const Wrapped = memo(Club); export { Wrapped as default }`: the default is what the wrapper is handed.
                Some(wrapped_alias(index, own).into())
            } else {
                // `const Wired = connect(map)(Club); export { Wired as Club }` runs the module's own `Club`.
                (!is_made_from(index, own, alias)).then(|| own.into())
            };
        }
        exports.push(export);
    }
}

/// `export default …`, and `export = …` of TypeScript.
fn is_default_export(statement: Node) -> bool {
    statement.children().any(|part| part.is_word("default") || part.is_word("="))
}

fn default_export<'t>(index: &Index<'t>, statement: Node<'t>) -> Export<'t> {
    let (k, f) = (kinds(), fields());
    let mut export = Export { name: "default".into(), kind: "default", line: index.line(statement), ..Export::default() };
    let Some(value) = statement.child(f.value).or_else(|| statement.child(f.declaration)).map(|value| peel_types(index, value, None)) else { return export };
    export.source_name = if value.is(k.identifier) {
        Some(wrapped_alias(index, value.text()).into())
    } else if value.is_one_of(&[k.class, k.function_declaration, k.abstract_class_declaration, k.class_declaration]) {
        value.text_of(f.name).map(Text::Borrowed)
    } else {
        // `export default memo(function Crest() {…})`, `withRouter(Garage)`: what the wrapper is handed.
        wrapped_default_name(index, value, &|name| constant_initializer(index, name)).map(Text::Borrowed).or_else(|| lazy_default(value))
    };
    export.source_name = export.source_name.filter(|name| !name.is_empty());
    if value.is(k.new_expression) {
        export.instance_of = value.child_of(f.constructor, k.identifier).map(|class| class.text().into());
    }
    let result = if value.is(k.identifier) { top_level_initializer(index, value.text()) } else { Some(value) };
    export.factory_of = factory_result(result).map(Text::Borrowed);
    if export.source_name.is_none() {
        export.returns_entry_of = default_table_entry(value);
    }
    export
}

// port: src/extractors/plugins/javascript/imports-exports.ts#JavaScriptImportExportExtractor.getDeclarationKind@f2ce826f0e10
// port: src/extractors/plugins/javascript/imports-exports.ts#FUNCTION_VALUE_TYPES@e575ebaf2c79
fn declaration_kind(declaration: Node) -> &'static str {
    let k = kinds();
    let mut declaration = declaration;
    while declaration.is(k.ambient_declaration) {
        let Some(inner) = parts_of(declaration).next() else { return "variable" };
        declaration = inner;
    }
    if is_variable_statement(declaration) {
        // `export const play = () => …` declares a function.
        let mut all = declarators(declaration);
        let only = all.next().filter(|_| all.next().is_none()).and_then(|declarator| declarator.child(fields().value));
        let is_function = only.is_some_and(|value| is_function_expression(value) || value.is(k.generator_function));
        return if is_function { "function" } else { "variable" };
    }
    if declaration.is_one_of(&[k.function_declaration, k.generator_function_declaration, k.function_signature, k.arrow_function]) {
        "function"
    } else if declaration.is_one_of(&[k.class_declaration, k.abstract_class_declaration]) {
        "class"
    } else if declaration.is(k.type_alias_declaration) {
        "type"
    } else if declaration.is(k.interface_declaration) {
        "interface"
    } else if declaration.is(k.enum_declaration) {
        "enum"
    } else {
        "variable"
    }
}

/// The lines that the names of a declarator in a function are bound in: those of its block, or of the function for a `var` and
/// for one in its own body.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#bindingScope@0c76cbf2387f
fn binding_lines(index: &Index, declarator: Node, function: Node) -> Lines {
    let k = kinds();
    let block = declarator.parent().filter(|statement| statement.is(k.lexical_declaration)).and_then(Node::parent);
    let scope = block.filter(|block| block.is(k.statement_block) && block.parent() != Some(function)).unwrap_or(function);
    Lines { line: index.line(scope), end_line: index.end_line(scope) }
}

/// The module of a name and the one that it has there, nothing where two rows disagree.
type Origin<'t> = Option<(Text<'t>, Text<'t>)>;

/// Scopes are lines: where two rows of the same lines bind a name to different modules, neither keeps it.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#dropScopeTwins@a86ffbf9e3ec
fn drop_scope_twins<'t>(imports: &mut [Import<'t>], bound: &[usize]) {
    let mut origins: LookupMap<(Option<Lines>, Text<'t>), Origin<'t>> = LookupMap::new();
    for import in bound.iter().map(|import| &imports[*import]) {
        for name in &import.specifiers {
            let origin = Some(origin(&import.source, &import.aliases, import.is_default, name));
            let known = origins.entry((import.scope, name.clone())).or_insert_with(|| origin.clone());
            if *known != origin {
                *known = None;
            }
        }
    }
    for import in bound {
        let Import { scope, specifiers, .. } = &mut imports[*import];
        specifiers.retain(|name| origins.get(&(*scope, name.clone())).is_some_and(Option::is_some));
    }
}

/// What `module.exports = value` says of the module's default: nothing where it is none, and else the name that it has in the
/// module, where it has one.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#cjsDefault@4e3d3709fa3f
fn commonjs_default<'t>(index: &Index<'t>, assignment: Option<Node<'t>>) -> Option<Option<Text<'t>>> {
    let (k, f) = (kinds(), fields());
    let value = common_js_export(index, assignment).filter(|export| export.name.is_none())?.value;
    let name = if value.is(k.identifier) {
        Some(value.text())
    } else if value.is_one_of(&[k.function_expression, k.class]) {
        value.text_of(f.name)
    } else {
        None
    };
    match name.filter(|name| !name.is_empty()) {
        Some(name) => Some(Some(name.into())),
        None => exported_function(index, value).map(|_| None),
    }
}

/// The names that a CommonJS module hands on: `module.exports = { build, forge: maker }`, `exports.build = build`, of names that
/// a `require` binds, or of its own functions and classes under another name.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#cjsBarrelExports@ff3bbcc216eb
fn commonjs_barrel<'t>(index: &Index<'t>, assignment: Option<Node<'t>>, line: u32, exports: &mut Vec<Export<'t>>) {
    let (k, f) = (kinds(), fields());
    let Some(export) = common_js_export(index, assignment) else { return };
    let names = index.module_names();
    if names.required.is_empty() && names.declared.is_empty() {
        return;
    }
    let row = |name: Text<'t>, value: Node<'t>| {
        let own = value.text();
        let is_own = || *name != *own && names.declared.contains(own);
        let is_handed_on = value.is(k.identifier) && (names.required.contains(own) || is_own());
        let is_told = is_handed_on || (names.declared.contains(&*name) && stands_for_another(index, value, &name));
        let source_name = (*name != *own).then_some(own.into());
        is_told.then(|| Export { name, kind: "re-export", line, source_name, ..Export::default() })
    };
    if let Some(name) = export.name {
        exports.extend(row(name, export.value));
        return;
    }
    for part in export.value.named_children().filter(|_| export.value.is(k.object)) {
        if part.is(k.shorthand_property_identifier) && names.required.contains(part.text()) {
            exports.push(Export { name: part.text().into(), kind: "re-export", line, ..Export::default() });
        } else if part.is(k.pair) {
            let key = part.child(f.key).filter(|key| key.is_one_of(&[k.property_identifier, k.string]));
            exports.extend(key.zip(part.child(f.value)).and_then(|(key, value)| row(strip_quotes(key.text()).into(), value)));
        }
    }
}

/// Whether a value that is exported under a name of the module is surely not what the module has under that name: a member of
/// another module (`{ begin: chain.beginChain }`), or a constant that is not made of it.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#standsForAnother@b4fe5a86745e
fn stands_for_another<'t>(index: &Index<'t>, value: Node<'t>, name: &str) -> bool {
    let (k, f) = (kinds(), fields());
    if value.is(k.member_expression) {
        return value.child_of(f.object, k.identifier).is_some_and(|head| head.text() != name && index.module_names().required.contains(head.text()));
    }
    value.is(k.identifier) && value.text() != name && constant_initializer(index, value.text()).is_some() && !is_made_from(index, value.text(), name)
}

/// The names at the top of a module that a `require` binds, and those of its classes and functions.
#[derive(Default)]
pub struct ModuleNames<'t> {
    required: NameSet<'t>,
    declared: NameSet<'t>,
}

// port: src/extractors/plugins/javascript/imports-exports.ts#moduleNames@5b6439635989
pub fn module_names<'t>(index: &Index<'t>) -> ModuleNames<'t> {
    let (k, f) = (kinds(), fields());
    let mut names = ModuleNames::default();
    for statement in index.tree.root().named_children() {
        if statement.is_one_of(&[k.class_declaration, k.function_declaration, k.generator_function_declaration]) {
            if let Some(name) = statement.text_of(f.name).filter(|name| !name.is_empty()) {
                names.declared.insert(name);
            }
        }
        for declarator in Some(statement).filter(|statement| is_variable_statement(*statement)).into_iter().flat_map(declarators) {
            let (Some(value), Some(target)) = (declarator.child(f.value), declarator.child(f.name)) else { continue };
            let is_name = target.is(k.identifier);
            if is_name && (is_function_expression(value) || value.is_one_of(&[k.generator_function, k.class])) {
                names.declared.insert(target.text());
            }
            if source_of_require(value).is_none_or(str::is_empty) {
                continue;
            }
            if is_name {
                names.required.insert(target.text());
            } else if target.is(k.object_pattern) {
                for name in pattern_bindings(target).0 {
                    names.required.insert(name);
                }
            }
        }
    }
    names
}

/// The files that webpack's loaders are named before (`style-loader!css-loader?modules!./helper`), without a `?query`. What names
/// loaders alone is no file. A path before the last `!` is the file, and what follows is SystemJS's (`./club.css!text`).
///
// port: src/extractors/plugins/javascript/imports-exports.ts#stripInlineLoaders@0dcd99782229
fn strip_inline_loaders(mut imports: Vec<Import<'_>>) -> Vec<Import<'_>> {
    fn cut<'t>(source: &Text<'t>, part: std::ops::Range<usize>) -> Text<'t> {
        let end = source[part.clone()].find('?').map_or(part.end, |query| part.start + query);
        model::cut(source, part.start..end)
    }
    imports.retain_mut(|import| {
        let Some(bang) = import.source.rfind('!') else { return true };
        let head = cut(&import.source, 0..bang);
        if js_regex!(r"^\.{0,2}\/").test(&*head) || js_regex!(r"\.[A-Za-z0-9]+$").test(&*head) {
            import.source = head;
            return true;
        }
        import.source = cut(&import.source, bang + 1..import.source.len());
        !import.source.is_empty()
    });
    imports
}

/// What is bound of a module that is loaded there: all of it (`const match = require("./match")`), members of it
/// (`const { kickOff: start } = require("./match")`) or one (`const start = require("./match").kickOff`).
#[derive(Clone)]
pub struct RequireBinding<'t> {
    pub source: Text<'t>,
    pub specifiers: Vec<Text<'t>>,
    pub is_default: bool,
    pub aliases: Aliases<'t>,
}

fn texts(names: Vec<&str>) -> Vec<Text<'_>> {
    names.into_iter().map(Text::Borrowed).collect()
}

/// The binding of a target and its value, the two sides of a declarator or of an assignment.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#requiredAs@56f194dc35e3
fn required_as<'t>(name: Node<'t>, value: Node<'t>) -> Option<RequireBinding<'t>> {
    let (k, f) = (kinds(), fields());
    if value.is(k.member_expression) && name.is(k.identifier) {
        let source = source_of_require(value.child(f.object)?)?;
        let member = value.text_of(f.property).filter(|member| !member.is_empty())?;
        // `require("./x").default` is the default export of the module.
        let is_default = member == "default";
        let aliases = Some((name.text(), member.into())).filter(|(name, member)| !is_default && member != name).into_iter().collect();
        return Some(RequireBinding { source: source.into(), specifiers: vec![name.text().into()], is_default, aliases });
    }
    let source = source_of_require(value)?;
    if name.is(k.identifier) {
        return Some(RequireBinding { source: source.into(), specifiers: vec![name.text().into()], is_default: true, aliases: Keyed::default() });
    }
    if !name.is(k.object_pattern) {
        return None;
    }
    let (names, aliases) = pattern_bindings(name);
    let (specifiers, aliases) = (texts(names), aliases_where(&aliases, |name, own| name != own));
    (!specifiers.is_empty()).then_some(RequireBinding { source: source.into(), specifiers, is_default: false, aliases })
}

/// What a declarator in a function binds of a module: the names are the function's. Nothing at the top of a module, and nothing
/// in a module of a bundle.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#localRequireBinding@a6fd065c6225
pub fn local_require_binding<'t>(index: &Index<'t>, declarator: Node<'t>) -> Option<RequireBinding<'t>> {
    require_binding(declarator).filter(|_| enclosing_function_node(index, declarator).is_some() && !is_bundled_require(index, declarator))
}

// port: src/extractors/plugins/javascript/imports-exports.ts#requireBinding@a6e68abd7c14
pub fn require_binding(declarator: Node<'_>) -> Option<RequireBinding<'_>> {
    required_as(declarator.child(fields().name)?, declarator.child(fields().value)?)
}

/// An assignment that gives a variable a module.
pub struct AssignedRequire<'t> {
    assignment: Node<'t>,
    binding: RequireBinding<'t>,
}

/// The names of the modules that variables are given later: calling one of them runs the module.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#assignedRequireNames@e375709f5812
pub fn assigned_require_names<'t>(index: &Index<'t>) -> Vec<Text<'t>> {
    index.assigned_bindings().iter().flat_map(|required| &required.binding.specifiers).cloned().collect()
}

/// The modules that variables of the program are given by an assignment (`let chain; … chain = require("./chain")`). Only a
/// variable that the module declares once and without a value, and that is given that one module alone, or nothing: any other
/// write leaves open what it is, and so does a nearer one of the name anywhere, because the row counts for the whole file.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#assignedRequires@f0e0e9c63bf8
// port: src/extractors/plugins/javascript/imports-exports.ts#readAssignedRequires@a36d9084967d
// port: src/extractors/plugins/javascript/imports-exports.ts#UNSET@1df11643a84d
pub fn assigned_requires<'t>(index: &Index<'t>) -> Vec<AssignedRequire<'t>> {
    let (k, f) = (kinds(), fields());
    let is_unset = |value: &str| matches!(value, "null" | "undefined" | "void 0");
    let writes = index.of_kinds(&[k.assignment_expression, k.augmented_assignment_expression, k.update_expression, k.for_in_statement]);
    let binding = |assignment: Node<'t>| {
        let binding = required_as(assignment.child(f.left)?, assignment.child(f.right)?).filter(|_| assignment.is(k.assignment_expression))?;
        (!is_bundled_require(index, assignment)).then_some(AssignedRequire { assignment, binding })
    };
    let given: Vec<AssignedRequire> = writes.iter().copied().filter_map(binding).collect();
    if given.is_empty() {
        return given;
    }
    // How often the module declares a name without a value; with one it counts twice.
    let mut unset: LookupMap<&str, usize> = LookupMap::new();
    for declarator in index.tree.root().named_children().filter(|statement| is_variable_statement(*statement)).flat_map(declarators) {
        if let Some(name) = declarator.child_of(f.name, k.identifier) {
            let count = unset.entry(name.text()).or_default();
            *count = if declarator.text_of(f.value).is_none_or(is_unset) { *count + 1 } else { 2 };
        }
    }
    let is_open = |name: &str| unset.get(name) == Some(&1);
    // `chain.ready = true` writes a member and not the name.
    let mut writes_of: LookupMap<&str, Vec<Node>> = LookupMap::new();
    for write in writes {
        let target = write.child(f.left).or_else(|| write.child(f.argument));
        let Some(target) = target.filter(|target| !target.is_one_of(&[k.member_expression, k.subscript_expression])) else { continue };
        for name in target.text().split(|c| !model::is_word(c) && c != '$').filter(|name| is_open(name)) {
            let writes = writes_of.entry(name).or_default();
            if writes.last() != Some(&write) {
                writes.push(write);
            }
        }
    }
    let names: LookupSet<&str> = given.iter().flat_map(|given| &given.binding.specifiers).map(|name| &**name).collect();
    let mut nearer = NameSet::new();
    for name in index.of_kinds(&[k.identifier, k.shorthand_property_identifier_pattern]) {
        let text = name.text();
        if names.contains(text) && !nearer.contains(text) && bound_below_module_at(index, name, text) {
            nearer.insert(text);
        }
    }
    let origin = |binding: &RequireBinding<'t>, name: &Text<'t>| origin(&binding.source, &binding.aliases, binding.is_default, name);
    let agrees = |name: &Text<'t>, binding: &RequireBinding<'t>| {
        let is_same = |write: &Node<'t>| {
            if !write.is(k.assignment_expression) || binding_scope_at(index, *write, name, None) != BindingScope::Module {
                return false;
            }
            match given.binary_search_by_key(&write.index(), |given| given.assignment.index()) {
                Ok(other) => origin(&given[other].binding, name) == origin(binding, name),
                Err(_) => write.child_of(f.left, k.identifier).is_some() && write.text_of(f.right).is_some_and(is_unset),
            }
        };
        is_open(name) && !nearer.contains(&**name) && writes_of.get(&**name).is_none_or(|writes| writes.iter().all(is_same))
    };
    // The first binding of a name decides for all of them.
    let mut verdicts: LookupMap<Text<'t>, bool> = LookupMap::new();
    let mut stated: LookupSet<Text<'t>> = LookupSet::new();
    let mut settled = Vec::new();
    for AssignedRequire { assignment, binding } in &given {
        let mut binding = binding.clone();
        let specifiers = std::mem::take(&mut binding.specifiers);
        binding.specifiers =
            specifiers.into_iter().filter(|name| !stated.contains(name) && *verdicts.entry(name.clone()).or_insert_with(|| agrees(name, &binding))).collect();
        for name in &binding.specifiers {
            stated.insert(name.clone());
        }
        binding.aliases = aliases_where(&binding.aliases, |name, _| binding.specifiers.iter().any(|kept| kept == name));
        if !binding.specifiers.is_empty() {
            settled.push(AssignedRequire { assignment: *assignment, binding });
        }
    }
    settled
}

/// Whether `require` is the parameter of a module that a bundle holds, under an id (`define("league/match", [...], function
/// (require, exports) {…})`) or in its table (`{ 1: [function (require) {…}] }`): its paths are none of the file's. One in a
/// lone `define(function (require) {…})` has the file's own place.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#bundledRequire@905e51644acc
fn is_bundled_require<'t>(index: &Index<'t>, node: Node<'t>) -> bool {
    let k = kinds();
    let own = node.around().find(|function| is_function(*function) && param_names(index, *function).iter().any(|name| name == "require"));
    own.and_then(Node::parent)
        .is_some_and(|holder| holder.is_one_of(&[k.array, k.pair]) || (holder.is(k.arguments) && holder.named_child(0).is_some_and(|first| first.is(k.string))))
}

/// The path of `require("./x")`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#requiredSource@d7770a446602
pub fn required_source<'t>(_: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    source_of_require(node).map(Text::Borrowed)
}

pub fn source_of_require(node: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    if !node.is(k.call_expression) || node.text_of(f.function) != Some("require") {
        return None;
    }
    let mut arguments = node.child(f.arguments)?.named_children();
    let only = arguments.next().filter(|_| arguments.next().is_none())?;
    only.is(k.string).then(|| strip_quotes(only.text()))
}

/// The names that a pattern binds, and those of them that the module calls by another one: `{ f: g }`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#patternBindings@a7b64758ed3e
fn pattern_bindings(pattern: Node<'_>) -> (Vec<&str>, Aliases<'_>) {
    let (k, f) = (kinds(), fields());
    let mut names = Vec::new();
    let mut aliases = Aliases::default();
    for part in pattern.named_children() {
        if part.is(k.shorthand_property_identifier_pattern) {
            names.push(part.text());
        } else if part.is(k.object_assignment_pattern) {
            names.extend(part.child_of(f.left, k.shorthand_property_identifier_pattern).map(Node::text));
        } else if part.is(k.pair_pattern) {
            let key = part.child(f.key).filter(|key| key.is_one_of(&[k.property_identifier, k.string]));
            if let (Some(name), Some(key)) = (part.child_of(f.value, k.identifier), key) {
                names.push(name.text());
                aliases.set(name.text(), strip_quotes(key.text()).into());
            }
        }
    }
    (names, aliases)
}

/// What is bound of a module that is loaded while the file runs. As a namespace it is the whole module under one name.
#[derive(Default)]
struct DynamicBinding<'t> {
    specifiers: Vec<Text<'t>>,
    aliases: Aliases<'t>,
    is_namespace: bool,
}

/// What an `import("./x")` binds where it stands: `const { f: g } = await import("./x")`, `import("./x").then(({ f }) => …)`,
/// `const m = await import("./x")`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#dynamicBindings@3794a9a6751f
fn dynamic_bindings(call: Node<'_>) -> Option<DynamicBinding<'_>> {
    let (k, f) = (kinds(), fields());
    let user = call.around().find(|node| !node.is_one_of(&[k.parenthesized_expression, k.await_expression]))?;
    let target = if user.is(k.variable_declarator) {
        user.child(f.name)?
    } else {
        if !user.is(k.member_expression) || user.text_of(f.property) != Some("then") {
            return None;
        }
        let callback = user.parent().filter(|call| call.is(k.call_expression))?.child(f.arguments)?.named_child(0)?;
        let parameters = Some(callback).filter(|callback| is_function_expression(*callback))?;
        let parameters = parameters.child(f.parameters).or_else(|| parameters.child(f.parameter))?;
        let first = if parameters.is(k.formal_parameters) { parameters.named_child(0)? } else { parameters };
        // TypeScript has the name of a parameter in one more node.
        if first.is_one_of(&[k.required_parameter, k.optional_parameter]) {
            first.child(f.pattern)?
        } else {
            first
        }
    };
    if target.is(k.object_pattern) {
        let (specifiers, aliases) = pattern_bindings(target);
        return Some(DynamicBinding { specifiers: texts(specifiers), aliases, is_namespace: false });
    }
    target.is(k.identifier).then(|| DynamicBinding { specifiers: vec![target.text().into()], is_namespace: true, ..DynamicBinding::default() })
}

/// What the call of a loader binds: `const club = await loadClub()`, `loadClub().then((club) => …)`. Without `await` a
/// declarator holds the promise, and a call that is given something is none of a loader.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#loaderBindings@93f49d674b7f
fn loader_bindings(call: Node<'_>) -> Option<DynamicBinding<'_>> {
    let k = kinds();
    let mut is_awaited = false;
    let user = call.around().find(|node| {
        is_awaited |= node.is(k.await_expression);
        !node.is_one_of(&[k.parenthesized_expression, k.await_expression])
    });
    let is_promise = user.is_some_and(|user| user.is(k.variable_declarator)) && !is_awaited;
    if !has_no_arguments(call) || is_promise {
        None
    } else {
        dynamic_bindings(call)
    }
}

/// Whether a call loads a component later: `lazy`, `React.lazy`, `loadable`, `defineAsyncComponent`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#LAZY_LOADER@f1efcd801a13
fn is_lazy_loader(call: Node) -> bool {
    let callee = call.text_of(fields().function).filter(|_| call.is(kinds().call_expression));
    js_regex!(r"(?:^|\.)(?:\w*[Ll]azy\w*|loadable|\w*[Aa]sync\w*Component\w*)$").test(callee.unwrap_or_default())
}

/// The name that a module has when it is loaded later: `const ClubPage = lazy(() => import("./ClubPage"))`. The default export
/// of a module that is nothing but such a loader has one that is made of the path.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#lazyBinding@f1a41c93316e
fn lazy_binding(import: Node<'_>) -> Option<Text<'_>> {
    let (k, f) = (kinds(), fields());
    let mut around = import.parent()?;
    // `import("./x").then((m) => ({ default: m.Club }))`: the chain stands for the import.
    while around.is(k.member_expression) && around.text_of(f.property) == Some("then") {
        let Some(call) = around.parent().filter(|call| call.is(k.call_expression)) else { break };
        around = call.parent()?;
    }
    while around.is_one_of(&[k.parenthesized_expression, k.await_expression]) {
        around = around.parent()?;
    }
    if around.is(k.return_statement) {
        around = around.parent().filter(|block| block.is(k.statement_block))?.parent()?;
    }
    let arguments = Some(around).filter(|function| is_function_expression(*function))?.parent().filter(|arguments| arguments.is(k.arguments))?;
    let call = arguments.parent().filter(|call| is_lazy_loader(*call))?;
    let holder = call.parent()?;
    if holder.is(k.export_statement) && holder.children().any(|part| part.is_word("default")) {
        let path = import.child(f.arguments)?.children().nth(1).filter(|path| path.is(k.string))?;
        return Some(lazy_default_name(strip_quotes(path.text())).into());
    }
    Some(holder.child_of(f.name, k.identifier).filter(|_| holder.is(k.variable_declarator))?.text().into())
}

/// The name of a component without one, by the module that it is loaded from: `ClubCard` for `./club-card.vue` and for
/// `./ClubCard/index.vue`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#lazyDefaultName@095d340f3ef8
fn lazy_default_name(source: &str) -> String {
    let mut parts = source.rsplit('/');
    let last = parts.next().unwrap_or_default();
    let of_folder = parts.next().filter(|_| js_regex!(r"^index\.[A-Za-z]+$").test(last));
    let stem = js_regex!(r"\.[A-Za-z]+$").replace(of_folder.unwrap_or(last), "");
    let name = js_regex!(r"(?:^|[-_.\s]+)(\w)", "g").replace_with(&*stem, |word| word.get(1).unwrap_or_default().to_ascii_uppercase());
    let name: String = name.chars().filter(|c| model::is_word(*c)).collect();
    if name.starts_with(|c: char| !c.is_ascii_digit()) {
        name
    } else {
        "LazyDefault".to_owned()
    }
}

/// The name that the loader of a default export binds: `export default lazy(() => import("./ClubPage"))`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#lazyDefaultOf@f7ae2858d20e
fn lazy_default(value: Node<'_>) -> Option<Text<'_>> {
    fn find(node: Node<'_>, depth: usize) -> Option<Node<'_>> {
        if is_import_call(node) {
            return Some(node);
        }
        if depth > 6 {
            None
        } else {
            node.named_children().find_map(|child| find(child, depth + 1))
        }
    }
    lazy_binding(Some(value).filter(|value| is_lazy_loader(*value)).and_then(|value| find(value, 0))?)
}

/// The table and the parameter of a function that gives an entry of a table: `page => endPoints[page]`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#defaultTableEntry@364c5fec0829
fn default_table_entry<'t>(function: Node<'t>) -> Option<EntryOf<'t>> {
    let (k, f) = (kinds(), fields());
    let body = function.child(f.body).filter(|_| is_function_expression(function))?;
    let value = if body.is(k.statement_block) {
        let mut code = parts_of(body);
        code.next().filter(|only| code.next().is_none() && only.is(k.return_statement))?.named_child(0)?
    } else {
        body
    };
    let parameters = function.child(f.parameters).or_else(|| function.child(f.parameter))?;
    let name_of = |parameter: Node<'t>| if parameter.is(k.identifier) { parameter.text() } else { parameter.text_of(f.pattern).unwrap_or_default() };
    let names: Names = if parameters.is(k.identifier) {
        std::iter::once(parameters.text().into()).collect()
    } else {
        parameters.named_children().map(|parameter| name_of(parameter).into()).collect()
    };
    table_entry(value, &names)
}

/// The value of a name that the module declares at its top, exported or not.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#topLevelInitializer@a695de2dd658
fn top_level_initializer<'t>(index: &Index<'t>, name: &str) -> Option<Node<'t>> {
    index.top_level_values().get(name).copied()
}

// port: src/extractors/plugins/javascript/imports-exports.ts#initializers@0855b932c082
pub fn top_level_values<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let mut held = LookupMap::new();
    for declarator in index.tree.root().named_children().filter_map(declaration_of).filter(|node| is_variable_statement(*node)).flat_map(declarators) {
        if let (Some(name), Some(value)) = (declarator.text_of(fields().name), declarator.child(fields().value)) {
            held.entry(name).or_insert(value);
        }
    }
    held
}

/// The same for a name that is never given another value.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#constantInitializer@30fe9e8a79af
fn constant_initializer<'t>(index: &Index<'t>, name: &str) -> Option<Node<'t>> {
    top_level_initializer(index, name).filter(|_| !index.assigned_targets().contains(name))
}

/// What an assignment anywhere gives a value.
pub fn assigned_targets<'t>(index: &Index<'t>) -> NameSet<'t> {
    let writes = [kinds().assignment_expression, kinds().augmented_assignment_expression].map(|kind| index.of(kind));
    writes.into_iter().flatten().map(|write| write.text_of(fields().left).unwrap_or_default()).collect()
}

/// The names that a value may be made of: all that it says, because what a call makes of them is not read
/// (`connect(map)(Club)`, `early || begin`). Not the function that a call right there runs, whose result it is, and not what a
/// function in the settings of such a maker reads (`connect((state) => pick(state))(Club)`). A function, a class, an object and
/// a literal are what they say, and made of nothing.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#handedNames@668787b6f147
// port: src/extractors/plugins/javascript/imports-exports.ts#OWN_VALUE@935408036f29
fn handed_names<'t>(index: &Index<'t>, value: Node<'t>) -> Vec<&'t str> {
    let (k, f) = (kinds(), fields());
    let start = peel_types(index, value, None);
    let is_own = is_function_expression(start) || start.is_one_of(&[k.class, k.object, k.array, k.string, k.template_string, k.number, k.regex]);
    // A constant that is named after the function in its wrapper is that function.
    if is_own || wrapped_function(index, start).is_some() || handler_of(index, start, false).is_some() {
        return Vec::new();
    }
    let mut names = Vec::new();
    let mut seen = NameSet::new();
    let mut open = vec![(start, false, false)];
    while let Some((node, in_closure, in_settings)) = open.pop() {
        if in_settings && is_function_expression(node) {
            continue;
        }
        if node.is_one_of(&[k.identifier, k.shorthand_property_identifier]) && !seen.contains(node.text()) {
            // What a closure binds itself is no name of the module.
            if !in_closure || binding_scope_at(index, node, node.text(), Some(start)) != BindingScope::Inner {
                seen.insert(node.text());
                names.push(node.text());
            }
        }
        let in_closure = in_closure || is_function_expression(node);
        let run = if in_closure { None } else { node.child(if node.is(k.new_expression) { f.constructor } else { f.function }) };
        for child in node.named_children() {
            let is_run = Some(child) == run;
            if !is_run || !child.is(k.identifier) {
                open.push((child, in_closure, in_settings || (is_run && child.is(k.call_expression))));
            }
        }
    }
    names
}

/// The names that the constants of a module may be made of, for each that was asked about.
#[derive(Default)]
pub struct Handed<'t>(RefCell<LookupMap<&'t str, Rc<Vec<&'t str>>>>);

/// Whether a constant of the module is made of another of its names, through others too: `const Seen = memo(Club)`,
/// `const Wired = connect(map)(Seen)`.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#madeFrom@2218d77b0726
fn is_made_from<'t>(index: &Index<'t>, name: &'t str, from: &str) -> bool {
    /// So many names are followed.
    const MOST: usize = 8;
    let mut seen = vec![name];
    let mut at = 0;
    while let Some(name) = seen.get(at).copied() {
        at += 1;
        let known = index.handed_by_name().0.borrow().get(name).cloned();
        let names = known.unwrap_or_else(|| {
            let names = Rc::new(constant_initializer(index, name).map_or_else(Vec::new, |value| handed_names(index, value)));
            index.handed_by_name().0.borrow_mut().insert(name, names.clone());
            names
        });
        if names.contains(&from) {
            return true;
        }
        if seen.len() < MOST {
            for name in &*names {
                if !seen.contains(name) {
                    seen.push(name);
                }
            }
        }
    }
    false
}

/// What a default export is called: the component in the wrapper that a name holds (`const Wrapped = memo(Club)`), or the name.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#wrappedAlias@26954cee90de
fn wrapped_alias<'t>(index: &Index<'t>, name: &'t str) -> &'t str {
    let held = constant_initializer(index, name);
    held.and_then(|held| wrapped_default_name(index, held, &|name| constant_initializer(index, name))).unwrap_or(name)
}

/// The factory that a value is the result of: `ClubApi()`, also in a `new Proxy(ClubApi(), handler)`. Whether it is one is not
/// asked here.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#factoryResultOf@b9288645a7f9
fn factory_result(value: Option<Node<'_>>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let typed = [k.parenthesized_expression, k.as_expression, k.satisfies_expression, k.non_null_expression];
    let mut value = value?.under(&typed)?;
    if value.is(k.new_expression) && value.text_of(f.constructor) == Some("Proxy") {
        value = first_argument(value)?.under(&typed)?;
    }
    if value.is(k.call_expression) {
        value.child_of(f.function, k.identifier).map(Node::text)
    } else {
        None
    }
}

/// The factories whose result the file exports.
///
// port: src/extractors/plugins/javascript/imports-exports.ts#exportedFactoryNames@9c4e25cab70a
pub fn exported_factory_names<'t>(index: &Index<'t>) -> NameSet<'t> {
    let (k, f) = (kinds(), fields());
    let mut names = NameSet::new();
    for statement in index.tree.root().named_children().filter(|statement| statement.is(k.export_statement)) {
        if let Some(declaration) = statement.child(f.declaration) {
            declarators(declaration).filter_map(|declarator| factory_result(declarator.child(f.value))).for_each(|name| {
                names.insert(name);
            });
        } else if is_default_export(statement) {
            let value = statement.child(f.value);
            let named = value.filter(|value| value.is(k.identifier));
            if let Some(name) = factory_result(named.map_or(value, |name| top_level_initializer(index, name.text()))) {
                names.insert(name);
            }
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{with_grammar, with_tree};
    use crate::Grammar;

    /// A row as a line: the module, the names, and what is said of them.
    fn drawn(import: &Import) -> String {
        let mut line = format!("{} {} {{{}}}", import.line, import.source, import.specifiers.join(","));
        let marks =
            [(import.is_default, "default"), (import.is_namespace, "all"), (import.is_type, "type"), (import.common_js, "require"), (import.dynamic, "late")];
        for word in marks.into_iter().filter(|(holds, _)| *holds).map(|(_, word)| word).chain(import.late_reads.then_some("unread")) {
            line = format!("{line} {word}");
        }
        if let Some(Lines { line: from, end_line }) = import.scope {
            line = format!("{line} {from}-{end_line}");
        }
        for (name, own) in import.aliases.rows() {
            line = format!("{line} {name}={own}");
        }
        import.unused.iter().fold(line, |line, name| format!("{line} -{name}"))
    }

    fn imports(text: &str) -> Vec<String> {
        with_tree(text, |index| extract_imports(index, false).iter().map(drawn).collect())
    }

    fn exports(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let line = |row: &Export| {
                let facts = [
                    ("from", row.source.as_deref()),
                    ("as", row.source_name.as_deref()),
                    ("new", row.instance_of.as_deref()),
                    ("made by", row.factory_of.as_deref()),
                    ("entry of", row.returns_entry_of.as_ref().map(|entry| &*entry.table)),
                ];
                facts
                    .into_iter()
                    .filter_map(|(word, name)| Some(format!(" {word} {}", name?)))
                    .fold(format!("{} {}", row.kind, row.name), |line, fact| line + &fact)
            };
            extract_exports(index).iter().map(line).collect()
        })
    }

    #[test]
    fn an_import_says_what_it_binds() {
        for (text, expected) in [
            ("import Club, { kick as shoot, goal } from './club'; shoot(); Club;", "1 ./club {Club,shoot,goal} default shoot=kick -goal"),
            ("import * as club from './club'; club.kick();", "1 ./club {club} all"),
            ("import type { Club } from './club'; let a: Club;", "1 ./club {Club} type"),
            ("import './styles.css';", "1 ./styles.css {}"),
            ("import club = require('./club');", "1 ./club {club} default require"),
            ("const { kick: shoot, ...rest } = require('./club');", "1 ./club {shoot} require shoot=kick"),
            ("const kick = require('./club').kick;", "1 ./club {kick} require"),
            ("if (home) require('./club');", "1 ./club {} require"),
            ("server.register(require('./club'));", "1 ./club {} require"),
            ("function load() {\n  const club = require('./club');\n}", "2 ./club {club} default require late 1-3"),
            ("let club;\nclub = require('./club');", "2 ./club {club} default require"),
            ("import kit from 'raw!./kit.css'; kit;", "1 ./kit.css {kit} default"),
            // A name that is missing is not an unused one.
            ("import { away as } from './kit';", "1 ./kit {}"),
            ("import React from 'react'; const a = <b />;", "1 react {React} default unread"),
            ("/** @jsx h */ import { h } from 'preact';", "1 preact {h} unread"),
        ] {
            let rows = imports(text);
            assert_eq!(rows.iter().map(|row| row.replace(" unread", "")).collect::<Vec<_>>(), [expected.replace(" unread", "")], "{text}");
        }
        assert_eq!(imports("/// <reference path=\"club.d.ts\" />\nrun();"), ["1 ./club.d.ts {}"]);
    }

    #[test]
    fn a_module_is_loaded_when_its_code_runs() {
        for (text, expected) in [
            ("const Club = lazy(() => import('./club'));", "1 ./club {Club} default late"),
            ("async function load() { const { kick: shoot } = await import('./club'); }", "1 ./club {shoot} late shoot=kick"),
            ("import('./club').then(({ kick }) => kick());", "1 ./club {kick} late"),
            ("import('./club');", "1 ./club {} late"),
        ] {
            assert_eq!(imports(text), [expected], "{text}");
        }
        assert_eq!(lazy_default_name("./pages/home-page/index.tsx"), "HomePage");
        assert_eq!(lazy_default_name("./club_list.vue"), "ClubList");
    }

    #[test]
    fn a_name_that_is_read_while_the_module_loads_is_told_apart() {
        let rows = imports("import { kick } from './kick';\nimport { goal } from './goal';\nkick();\nexport const shoot = () => goal();");
        assert_eq!(rows, ["1 ./kick {kick}", "2 ./goal {goal} unread"]);
    }

    #[test]
    fn two_rows_of_the_same_lines_bind_no_name() {
        let rows = imports("function load() { if (home) { const club = require('./home'); } else { const club = require('./away'); } }");
        assert_eq!(rows, ["1 ./home {} default require late 1-1", "1 ./away {} default require late 1-1"]);
    }

    #[test]
    fn an_export_has_its_kind_and_its_source() {
        for (text, expected) in [
            ("export function kick() {}", vec!["function kick"]),
            ("export const { a, b: [c] } = club, d = 1;", vec!["variable a", "variable c", "variable d"]),
            (
                "export class Club {} export interface Kit {} export type Goal = 1; export enum Side {}",
                vec!["class Club", "interface Kit", "type Goal", "enum Side"],
            ),
            ("export default function kick() {}", vec!["default default as kick"]),
            ("function kick() {} export { kick as shoot };", vec!["re-export shoot as kick"]),
            ("export { kick as shoot } from './club';", vec!["re-export shoot from ./club as kick"]),
            ("export * from './club';", vec!["re-export * from ./club"]),
            ("export * as club from './club';", vec!["re-export club from ./club as *"]),
        ] {
            assert_eq!(exports(text), expected, "{text}");
        }
    }

    #[test]
    fn a_table_hands_out_one_of_its_entries() {
        let rows = exports("const clubs = { home: Home, away: Away };\nexport default (side) => clubs[side];");
        assert_eq!(rows, ["default default entry of clubs"]);
    }

    #[test]
    fn a_factory_is_known_by_its_result() {
        with_tree("function build() { return { kick() {} }; } module.exports = build(); export const club = createClub();", |index| {
            assert_eq!(top_level_initializer(index, "club").map(Node::text), Some("createClub()"));
        });
    }

    #[test]
    fn a_module_of_node_is_read_in_plain_javascript() {
        with_grammar(Grammar::JavaScript, "let chain; try { chain = require('./chain'); } catch {} let kit = require('./a'); kit = require('./b');", |index| {
            assert_eq!(assigned_require_names(index), ["chain"]);
            let calls: Vec<_> = index.tree.nodes().filter(|node| node.is(kinds().call_expression)).filter_map(|call| required_source(index, call)).collect();
            assert_eq!(calls, ["./chain", "./a", "./b"]);
        });
    }
}
