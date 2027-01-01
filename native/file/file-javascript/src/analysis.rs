//! All that is read of a file, step after step, and its JSON.
//!
//! A step gives its part back, and the part is put in its place here. Only what a preparation has left for the end and what the
//! markup adds may change what is there already.

use std::cell::OnceCell;

use file_core::facts::write_warnings;
use file_core::{is_test, Answer, File, FrameworkHints, OfText, Record, Source, Spec, SETUP};
use file_syntax::{directives, parse_errors};
use file_tree::Tree;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{Kind, Writer};

use crate::index::{Index, Names};
use crate::node_utils::NamedLines;
use crate::prepare::{prepare, Finish, Outcome};
use crate::records::{Analysis, Call, Calls, Class, DataSource, Function, Json, ParseErrors, Text};
use crate::shared::call_graph::extract_top_level_calls;
use crate::shared::classify::{classify, CallScope, FileScope};
use crate::shared::kept::{drop_secrets, keep_shared_line_columns};
use crate::shared::source_targets::enrich_file_data_sources;
use crate::shared::typed_receivers::restore_typed_receiver_calls;
use crate::variable_aliases::{VariableAlias, VariableAliases};
use crate::*;

/// How deep the tree of a text may be. A reader that goes down a tree may call itself for each level: this many have room on the
/// stack of the module. A program that somebody has written has a few hundred at most. A deeper one is left to
/// TypeScript, whose own stack does not reach so far.
const DEEPEST: usize = 2_000;

/// Keeps the text and the tree for as long as what is read of them.
#[derive(Default)]
struct Kept<'t> {
    text: OnceCell<String>,
    tree: OnceCell<Tree<'t>>,
}

/// Reads a file: its analysis as JSON, or why there is none yet.
pub fn analysis(file: &File, spec: &Spec, hints: &FrameworkHints) -> Result<String, Answer> {
    read_file(&Kept::default(), file, spec, hints)
}

// port: src/core/file-analyzer.ts#readWithGrammar@321086e5d36a
fn read_file<'t>(kept: &'t Kept<'t>, file: &'t File<'t>, spec: &Spec, hints: &FrameworkHints) -> Result<String, Answer> {
    // 1. What is parsed.
    let own = if file.language == "javascript" { "javascript" } else { "typescript" };
    let (language, embedded, finish, changed) = match prepare(file, own) {
        None => (own, false, Vec::new(), false),
        Some(Outcome::Skip(why)) => return Err(Answer::Refused(why)),
        Some(Outcome::Asks(paths)) => return Err(Answer::Asks(paths)),
        Some(Outcome::Read(prepared)) => {
            kept.text.get_or_init(|| prepared.text);
            (prepared.language, prepared.embedded, prepared.finish, true)
        }
    };
    let text = kept.text.get().map_or(file.text, String::as_str);
    let read = read(Grammar::of(language, file.path), text)?;
    let tree = kept.tree.get_or_init(|| read);
    if depth(tree) > DEEPEST {
        return Err(Answer::Failed("it is nested too deep".to_string()));
    }
    let index = &Index::new(file, tree, language, is_test(file, spec));

    let source = Source::new(file.text);
    let parsed = changed.then(|| Source::new(text));
    let mut of_text = OfText::new(&source, parsed.as_ref(), file, spec);
    let mut analysis = frame(index, &of_text);

    let scope = declarations(index, &mut analysis, embedded);
    facts_of_the_tree(index, &mut analysis);
    analysis.frameworks = frameworks(file.path, &analysis, hints);
    finish_and_markup(index, &mut analysis, &scope, finish);
    flows(index, &mut analysis);
    placed_routes(index, &mut analysis)?;
    analysis.sources.extend(directives(text).map(|(name, target)| DataSource {
        kind: "prop",
        name: name.into(),
        target: Some(target.into()),
        line: 1,
        order: vec![("calls", "target")],
        ..DataSource::default()
    }));

    // 28. How hard the functions are, and where the values of a request go.
    analysis.complexities = complexities::complexities_of(index, &analysis);
    if !index.in_test && !OfText::new(parsed.as_ref().unwrap_or(&source), None, file, spec).is_minified() {
        let taint = taint::javascript_taint(index);
        if !taint.functions.is_empty() || !taint.calls.is_empty() {
            analysis.taint = Json(Writer::text_of(|out| taint.write_facts(out)));
        }
        of_text.add_tainted(taint.tainted, parsed.as_ref().unwrap_or(&source).all_lines());
    }

    // 29. The comments above what is declared. 30. No secret is written.
    documentation::attach_doc_comments(index, &mut analysis);
    let of_classes = analysis.classes.iter_mut().map(|class| &mut class.field_values);
    [&mut analysis.constants, &mut analysis.module_values].into_iter().chain(of_classes).for_each(drop_secrets);

    let mut out = Writer::default();
    out.open(Kind::Object);
    analysis.write(&mut out);
    of_text.write_issues(&mut out, file.path);
    type_references::write_type_references(index, &analysis, &mut out);
    write_warnings(&mut out, analysis.imports.iter().map(|import| &*import.source));
    out.close(Kind::Object);
    Ok(out.finish())
}

/// How many nodes stand in one another at the deepest place.
fn depth(tree: &Tree) -> usize {
    let (mut open, mut deepest) = (Vec::new(), 0);
    for node in tree.nodes() {
        while open.last().is_some_and(|end| *end <= node.index()) {
            open.pop();
        }
        open.push(node.end_index());
        deepest = deepest.max(open.len());
    }
    deepest
}

/// 2. What is known of a file before anything of it is read.
fn frame<'t>(index: &Index<'t>, of_text: &OfText) -> Analysis<'t> {
    let parse_errors = index.tree.has_error().then(|| parse_errors(index.tree));
    Analysis {
        path: index.file.path,
        language: index.language,
        project: index.file.project,
        line_count: of_text.lines() as u32,
        parse_errors: parse_errors.map(|errors| ParseErrors { nodes: errors.nodes, missing: errors.missing, ratio: errors.ratio }),
        minified: of_text.is_minified(),
        vendored: of_text.is_vendored(),
        generated: of_text.is_generated(),
        ..Analysis::default()
    }
}

/// The frameworks that the file loads. A component file is one of its own, whatever it loads.
fn frameworks<'t>(path: &str, analysis: &Analysis<'t>, hints: &FrameworkHints) -> Vec<Text<'t>> {
    let mut found = hints.of(analysis.imports.iter().map(|import| &*import.source));
    for (ending, name) in [(".vue", "vue"), (".svelte", "svelte"), (".astro", "astro")] {
        if path.ends_with(ending) && !found.contains(&name) {
            found.push(name);
        }
    }
    found.into_iter().map(|name| name.to_string().into()).collect()
}

/// 3. to 15. Modules, functions, classes, routes and what they ask of others, and what each call is.
///
/// Gives what the calls are looked up in, which those of the markup are too.
fn declarations<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>, embedded: bool) -> FileScope<'t> {
    let file = index.file;
    analysis.imports = imports_exports::extract_imports(index, embedded);
    // The modules that the file names by a path of the project.
    let mut of_project: Names = LookupSet::default();
    for import in &mut analysis.imports {
        let names = if import.common_js { file.required } else { file.renamed };
        if let Some(name) = renamed(names, &import.source) {
            import.source = name.into();
            import.rewritten = true;
            of_project.insert(name.into());
        } else if import.source.starts_with('.') {
            of_project.insert(import.source.clone());
        }
    }
    analysis.exports = imports_exports::extract_exports(index);
    analysis.functions = functions_classes::reader::extract_functions(index);
    analysis.classes = functions_classes::reader::extract_classes(index);
    keep_shared_line_columns(&mut analysis.functions, &mut analysis.classes);
    if !index.in_test {
        (analysis.routes, analysis.route_facts) = routes::extract_routes(index);
    }
    components::rename_components(file.components, &mut analysis.routes);

    let (sources, mutations) = data_sources::visit::extract_data_access(index);
    analysis.sources = sources;
    let aliases = variable_aliases::extract_js_variable_aliases(index, &analysis.imports);
    enrich_file_data_sources(&mut analysis.sources, &analysis.imports, &aliases);
    let found = entities::extract_entities(index, analysis);
    entities::merge_entities(&mut analysis.classes, found.entities, &found.relations);
    analysis.relations = found.relations;
    analysis.schema_ops = found.schema_ops;
    analysis.mutations = mutations;
    analysis.events = events::extract_events(index);
    analysis.components = sub_components::extract_sub_components(index, &analysis.imports);

    let calls = extract_top_level_calls(index);
    let locals = functions_classes::origins::top_level_local_types(index);
    let has_readers = !analysis.functions.is_empty() || !analysis.classes.is_empty();
    if !calls.is_empty() || has_readers && locals.iter().any(|local| !local.of.is_empty()) {
        analysis.functions.insert(0, Function { local_types: locals, ..Function::setup(calls) });
    }
    let factory_heads = factory_heads(&aliases, &of_project);
    restore_typed_receiver_calls(&mut analysis.functions, &mut analysis.classes, &analysis.imports, &factory_heads);

    analysis.bindings = di_bindings::extract_js_di_bindings(index);
    analysis.type_aliases = type_aliases::extract_ts_type_aliases(index);
    analysis.name_aliases = type_aliases::extract_js_name_aliases(index);
    analysis.module_names = module_names::extract_js_module_names(index);

    let scope = file_scope(analysis, aliases);
    classify_all(index, analysis, &scope);
    scope
}

/// What the project calls a module that the file names so, where that is another name.
fn renamed<'t>(names: &[(&str, &'t str)], written: &str) -> Option<&'t str> {
    names.iter().find(|(name, _)| *name == written).map(|(_, name)| *name)
}

/// The names that hold what a function of the project makes.
fn factory_heads<'t>(aliases: &VariableAliases<'t>, of_project: &Names<'t>) -> Names<'t> {
    let is_made = |alias: &VariableAlias| matches!(alias, VariableAlias::Made { source, factory: Some(factory), .. } if !factory.is_empty() && of_project.contains(source));
    aliases.rows().into_iter().filter(|(name, alias)| !name.contains('.') && is_made(alias)).map(|(name, _)| name.clone()).collect()
}

/// The names that the file declares itself: a call of one is none of a database, whatever it is called.
fn file_scope<'t>(analysis: &Analysis<'t>, aliases: VariableAliases<'t>) -> FileScope<'t> {
    let mut symbols: Names = LookupSet::default();
    for function in analysis.functions.iter().filter(|function| function.name != SETUP) {
        symbols.insert(function.name.clone());
        if let Some(at) = function.name.find('.') {
            symbols.insert(part(&function.name, at));
        }
    }
    for class in &analysis.classes {
        symbols.insert(class.name.clone());
    }
    let nested = nested(&analysis.functions);
    let is_own = |function: &Function| function.test_case.is_none() && !function.name.contains('.') && !function.name.starts_with('<');
    let own_functions =
        analysis.functions.iter().zip(&nested).filter(|(function, nested)| !**nested && is_own(function)).map(|(function, _)| function.name.clone());
    let own_functions = own_functions.collect();
    for holder in map_holders(analysis, &symbols) {
        symbols.insert(holder);
    }
    FileScope { aliases, symbols, own_functions }
}

/// Objects whose every member is a function of the file or a name that it loads.
fn map_holders<'t>(analysis: &Analysis<'t>, symbols: &Names<'t>) -> Vec<Text<'t>> {
    let imported: LookupSet<&str> = analysis.imports.iter().flat_map(|import| &import.specifiers).map(|name| &**name).collect();
    let mut holders: Vec<(Text, bool)> = Vec::new();
    let mut at: LookupMap<Text, usize> = LookupMap::new();
    let functions = analysis.functions.iter().chain(analysis.classes.iter().flat_map(|class| &class.methods));
    for call in functions.flat_map(|function| function.calls.iter()).filter(|call| call.passed == Some("property")) {
        let Some((member, dot)) = call.returned_as.as_ref().and_then(|member| Some((member, member.find('.').filter(|dot| *dot > 0)?))) else { continue };
        let is_own = !call.name.contains('.') && (symbols.contains(&call.name) || imported.contains(&*call.name));
        let holder = part(member, dot);
        let place = *at.entry(holder.clone()).or_insert_with(|| {
            holders.push((holder, true));
            holders.len() - 1
        });
        holders[place].1 &= is_own;
    }
    holders.into_iter().filter(|(_, is_own)| *is_own).map(|(holder, _)| holder).collect()
}

/// The beginning of a text.
fn part<'t>(text: &Text<'t>, end: usize) -> Text<'t> {
    match text {
        Text::Borrowed(text) => Text::Borrowed(&text[..end]),
        Text::Owned(text) => Text::Owned(text[..end].to_string()),
    }
}

/// Which functions stand in another one.
// port: src/core/file-analyzer.ts#nestedFunctions@bf38c1663798
fn nested(functions: &[Function]) -> Vec<bool> {
    let mut nested = vec![false; functions.len()];
    let mut spans: Vec<usize> = (0..functions.len()).filter(|at| !functions[*at].name.starts_with('<')).collect();
    let lines = |at: usize| (functions[at].line, functions[at].end_line);
    spans.sort_by_key(|at| (lines(*at).0, std::cmp::Reverse(lines(*at).1)));
    let mut last = 0;
    for same in spans.chunk_by(|one, next| lines(*one) == lines(*next)) {
        let (_, end) = lines(same[0]);
        // One that begins before it, or ends behind it, holds it.
        same.iter().for_each(|at| nested[*at] = last >= end && last > 0);
        last = last.max(end);
    }
    nested
}

/// 15. What each call reaches, by what the file loads, names and binds.
fn classify_all<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>, of_file: &FileScope<'t>) {
    let imports = &analysis.imports;
    let methods = analysis.classes.iter_mut().flat_map(|class| &mut class.methods);
    for function in analysis.functions.iter_mut().chain(methods) {
        let scope = CallScope { of_file: Some(of_file), of_function: true, params: param_names(function), origins: receiver_origins(function) };
        classify(index, &mut function.calls, imports, &scope);
    }
    let scope = outside(of_file);
    let routes = analysis.routes.iter_mut().map(|route| &mut route.calls);
    let sources = analysis.sources.iter_mut().map(|source| &mut source.calls);
    routes.chain(sources).for_each(|calls| classify(index, calls, imports, &scope));
}

/// For a call that stands in no function.
fn outside<'s, 't>(of_file: &'s FileScope<'t>) -> CallScope<'s, 't> {
    CallScope { of_file: Some(of_file), ..CallScope::default() }
}

/// The names that the parameters of a function bind. One that takes an object apart binds those of its pattern.
fn param_names<'t>(function: &Function<'t>) -> Names<'t> {
    let words = |text: &str| js_regex!(r"[A-Za-z_$][\w$]*", "g").match_all(text).map(|found| found.as_str().to_string()).collect();
    let bound = |name| shared::destructuring::pattern_bindings(name).map(|bound| bound.into_iter().map(Text::into_owned).collect());
    let names = function.params.iter().flat_map(|param| -> Vec<String> { bound(&*param.name).unwrap_or_else(|| words(&param.name)) });
    names.map(Text::Owned).collect()
}

/// The names of a function that hold the result of a call of which no type is known. One that is bound twice says nothing.
fn receiver_origins<'t>(function: &Function<'t>) -> LookupMap<Text<'t>, Text<'t>> {
    let mut origins = LookupMap::new();
    for local in &function.local_types {
        let Some(from) = local.from.as_ref().filter(|from| !from.is_empty()) else { continue };
        if !local.of.is_empty() || local.from_index.is_some() || local.element || local.destructured || local.member {
            continue;
        }
        let from = if from.ends_with("()") { part(from, from.len() - 2) } else { from.clone() };
        origins.entry(local.name.clone()).and_modify(|from| *from = Text::Borrowed("")).or_insert(from);
    }
    origins
}

/// 16. to 22. What the tree says besides: each of them asks nothing of the others.
fn facts_of_the_tree<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>) {
    analysis.elements = interactive_elements::extract_interactive_elements(index);
    analysis.elements.extend(angular_template::extract_angular_interactive_elements(index));
    analysis.template_url = angular_template::extract_angular_template_url(index);
    analysis.custom_elements = web_components::extract_custom_elements(index);
    analysis.global_members = global_members::extract_global_members(index);
    analysis.client_bases = http_clients::extract_http_client_bases(index);
    analysis.listens = server_listens::extract_server_listens(index);
    analysis.store_modules = vuex::extract_store_modules(index);
    analysis.store_shapes = vuex_factories::extract_store_shapes(index);
    analysis.entry_points = entry_points::extract_entry_points(index);
    analysis.deployed = cdk_resources::extract_cdk_resources(index);
    analysis.client_registrations = http_clients::extract_http_client_registrations(index);
    analysis.proxy_rules = dev_proxies::extract_dev_proxy_rules(index);
    analysis.generated_clients = kubb::extract_kubb_configs(index);
    let mocked = test_mocks::extract_mocked_modules(index).into_iter();
    analysis.mocked_modules = mocked.map(|module| renamed(index.file.renamed, &module).map_or(module, Text::Borrowed)).collect();
    analysis.path_reads = file_path_reads::extract_java_script_file_path_reads(index);
    analysis.path_calls = path_arg_calls::extract_path_arg_calls(index);
    // A plain word that a test hands on names something of the test.
    analysis.path_calls.retain(|call| !(call.bare && index.in_test));
    analysis.dom_bindings = dom_bindings::extract_dom_bindings(index);
    analysis.scope_registrations = angularjs::extract_scope_registrations(index);
    analysis.instantiations = instantiations::extract_instantiations(index);
    analysis.module_values = module_values::extract_module_values(index);
    analysis.constants = string_constants::extract_string_constants(index);
    analysis.module_flow = value_flow::module_value_flow_of(index);
    analysis.attribute_reads = attribute_reads::extract_attribute_reads(index);
    analysis.navigations = browser_navigations::extract_browser_navigations(index);
    analysis.mounted = app_mounts::extract_app_mount(index);
    analysis.path_references = path_references::extract_path_references(index);
    analysis.template = component_tree::extract_jsx_component_tree(index);
    if analysis.template.is_empty() {
        analysis.template = angular_template::extract_angular_component_tree(index);
    }
}

/// 23. What the preparation has left for now. 24. What the markup calls and gives to the components in it.
fn finish_and_markup<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>, of_file: &FileScope<'t>, finish: Vec<Finish<'t>>) {
    finish.into_iter().for_each(|finish| finish(analysis, index));

    let functions = analysis.functions.iter().map(|function| &function.name);
    let declared: Names = functions.chain(analysis.classes.iter().flat_map(|class| &class.methods).map(|method| &method.name)).cloned().collect();
    let mut calls = markup_calls::markup_calls(index, &analysis.elements, &declared);
    if !calls.is_empty() {
        classify(index, &mut calls, &analysis.imports, &outside(of_file));
        let own = &mut setup_of(&mut analysis.functions).calls;
        let count = own.len();
        for call in calls {
            // A request of the markup is one of its own already.
            if !own[..count].iter().any(|known: &Call| known.line == call.line && known.name == call.name) {
                own.push(call);
            }
        }
    }
    analysis.prop_bindings = prop_bindings::prop_bindings(index);
    analysis.unread_prop_bindings = prop_bindings::unread_prop_bindings(index);
    analysis.prop_elements = prop_bindings::jsx_prop_elements(index);
    let props = prop_bindings::jsx_function_props(index, &declared, &analysis.imports);
    analysis.function_props.extend(props);
    analysis.subscriptions = component_subscriptions::component_subscriptions(index);
    analysis.context_values = provide_inject::context_values(index);
    analysis.bus_events = bus_events::bus_events(index);
    analysis.contract_calls = contract_calls::contract_calls(index);
    for mut function in markup_calls::markup_functions(index, &analysis.elements, &declared) {
        classify(index, &mut function.calls, &analysis.imports, &outside(of_file));
        analysis.functions.push(function);
    }
}

/// The function that stands for what the file runs itself, made where there is none.
fn setup_of<'f, 't>(functions: &'f mut Vec<Function<'t>>) -> &'f mut Function<'t> {
    let at = functions.iter().position(|function| function.name == SETUP).unwrap_or_else(|| {
        functions.insert(0, Function::setup(Calls::default()));
        0
    });
    &mut functions[at]
}

/// 25. and 26. What happens when a value changes.
fn flows<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>) {
    let named = named_lines(&analysis.functions, &analysis.classes);
    analysis.prop_flows = prop_flows::prop_flows(index, &named);
    analysis.subject_flows = subject_flows::subject_flows(index, &named);
    analysis.store_watch = store_watch::store_watch(index, &named);
    let cells = reactive_cells::reactive_cells(index, &named);
    analysis.cells = cells.filter(|cells| !cells.triggers.is_empty() && (!cells.writes.is_empty() || cells.triggers.iter().any(|trigger| trigger.immediate)));
    if analysis.cells.as_ref().is_some_and(|cells| cells.component) {
        setup_of(&mut analysis.functions);
    }
}

fn named_lines<'t>(functions: &[Function<'t>], classes: &[Class<'t>]) -> Vec<NamedLines<'t>> {
    let of = |name: Text<'t>, function: &Function<'t>| NamedLines { name, line: function.line, end_line: function.end_line };
    let methods = classes.iter().flat_map(|class| class.methods.iter().map(move |method| of(format!("{}.{}", class.name, method.name).into(), method)));
    functions.iter().filter(|function| function.name != SETUP).map(|function| of(function.name.clone(), function)).chain(methods).collect()
}

/// 27. The routes that follow from where the file lies.
fn placed_routes<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>) -> Result<(), Answer> {
    if index.in_test {
        return Ok(());
    }
    let placed = routes::placed_routes::placed_routes(index, analysis).map_err(Answer::Asks)?;
    analysis.routes.extend(placed.routes);
    if analysis.route_facts.is_empty() && !placed.facts.is_empty() {
        analysis.order.push(("routeFacts", "reactiveCells"));
    }
    analysis.route_facts.extend(placed.facts);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::{Import, TestCase};
    use crate::{read, Grammar};

    #[test]
    fn the_depth_of_a_tree_is_that_of_its_deepest_place() {
        let of = |text: &str| depth(&read(Grammar::JavaScript, text).expect("there is a tree"));
        assert_eq!(of(""), 1);
        // The program, the statement, the name.
        assert_eq!(of("club;"), 3);
        assert_eq!(of("(club); away; kit;"), 4);
        let blocks = |count| of(&["{".repeat(count), "}".repeat(count)].concat());
        assert_eq!(blocks(3_000), blocks(2_999) + 1);
    }

    fn function<'t>(name: &'t str, lines: (u32, u32), hands: &[(&'t str, &'t str)]) -> Function<'t> {
        let hand = |(name, member): &(&'t str, &'t str)| Call {
            name: (*name).into(),
            passed: Some("property"),
            returned_as: Some((*member).into()),
            ..Call::default()
        };
        Function { name: name.into(), line: lines.0, end_line: lines.1, calls: hands.iter().map(hand).collect::<Vec<_>>().into(), ..Function::default() }
    }

    fn sorted(names: &Names) -> String {
        const ASKED: [&str; 12] = ["<setup>", "kick", "pay", "Cup.draw", "Cup", "League", "sign", "tested", "ways", "mixed", "loaded", "far"];
        ASKED.into_iter().filter(|name| names.contains(*name)).collect::<Vec<_>>().join(" ")
    }

    #[test]
    fn a_file_declares_its_functions_its_classes_and_its_maps_of_functions() {
        let import = Import { specifiers: vec!["pass".into()], ..Import::default() };
        let sign = function("sign", (12, 13), &[("save", "far.save"), ("kick", "ways.away")]);
        let analysis = Analysis {
            functions: vec![
                function(
                    SETUP,
                    (1, 30),
                    &[("kick", "ways.home"), ("kick", "mixed.kick"), ("other", "mixed.other"), ("pass", "loaded.pass"), ("kick", "alone")],
                ),
                function("kick", (2, 5), &[]),
                function("pay", (3, 4), &[]),
                function("Cup.draw", (6, 7), &[]),
                Function { test_case: Some(TestCase::default()), ..function("tested", (8, 9), &[]) },
            ],
            classes: vec![Class { name: "League".into(), methods: vec![sign], ..Class::default() }],
            imports: vec![import],
            ..Analysis::default()
        };
        let scope = file_scope(&analysis, VariableAliases::default());
        // A map with one name of elsewhere is none, and a method is no name of the file.
        assert_eq!(sorted(&scope.symbols), "kick pay Cup.draw Cup League tested ways loaded");
        // Not what stands in another function, nor a member, nor a case of a test.
        assert_eq!(sorted(&scope.own_functions), "kick");
    }
}
