//! Files of Vue.

use file_core::{File, SETUP};
use js_regex::js_regex;
use lookup::LookupMap;
use model::trim_start;

use crate::bound_listeners::bound_listeners;
use crate::dispatch_map_props::{dispatch_map_holders_of, dispatch_map_props, imported_map_props, written_imported_bindings};
use crate::dynamic_components::add_dynamic_components;
use crate::events::{dynamic_emit_facts, tag_event_literals};
use crate::index::Names;
use crate::library_callbacks::{add_derived_library_members, derived_template_locals, library_holders_of, library_object_props};
use crate::markup_expressions::{mark_template_calls, template_lines, with_vue_expressions};
use crate::mentions::places;
use crate::option_callbacks::extract_option_callbacks;
use crate::prepare::{then_finish, Outcome, Prepared};
use crate::prop_bindings::{keep_prop_loops, vue_array_function_props, vue_passed_function_props};
use crate::reactive_triggers::add_reactive_triggers;
use crate::records::{Analysis, Calls, Function, Import, InScope, TemplateLoop, Text};
use crate::routes::screen_tables::screen_switch_facts;
use crate::shared::text_scan::LineStarts;
use crate::svelte_hooks::{add_function_props, add_template_components, with_default_export};
use crate::template_refs::add_template_refs;
use crate::template_scopes::template_loop_variables;
use crate::vue_declarations::read_vue_declarations;
use crate::vue_elements::{slot_functions, vue_function_props, vue_interactive_elements, Template};
use crate::vue_sfc::{Blanked, VueSfc};

/// A file of Vue is parsed as its scripts and what its template works out. What the template says of the component is added to
/// the analysis.
// port: src/extractors/plugins/javascript/vue-hooks.ts#vuePreprocess@da25c4687b45
pub fn vue_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    let raw = file.text;
    if !file.path.ends_with(".vue") {
        return None;
    }
    let sfc = VueSfc::of(raw);
    let mut text = Blanked::except_scripts(raw, &sfc.scripts);
    let scripts_only = text.written();
    with_vue_expressions(raw, &mut text);
    let mut prepared = Prepared::new(text.written(), sfc.language);
    prepared.embedded = true;
    let lines = template_lines(&scripts_only, &prepared.text);
    prepared.finish.push(Box::new(move |analysis, index| {
        mark_template_calls(&mut analysis.functions, &lines);
        with_default_export(analysis);
        add_named_files(raw, analysis);
        analysis.template = sfc.tree(raw);
        let script = sfc.script().unwrap_or_default();
        let declared = read_vue_declarations(&script);
        let takes_mixins = mark_mixins(&mut analysis.imports, &declared.mixins);
        let lines = LineStarts::of(raw);
        let text = sfc.template.filter(|template| !template.is_empty());
        let template = text.map(|text| Template { raw, text, start: raw.find(text).unwrap_or(0), lines: &lines });
        let owned = |names: Vec<&str>| names.into_iter().map(|name| Text::from(name.to_string())).collect::<Vec<_>>();
        let props = declared.props.map(owned);
        if let Some(template) = template {
            let mut elements = vue_interactive_elements(template);
            elements.extend(bound_listeners(template, &script));
            keep_prop_loops(&mut elements, props.as_deref());
            analysis.elements.extend(elements);
            add_given_functions(analysis, template, &script, takes_mixins.then(|| props.as_deref().unwrap_or_default()));
            add_template_facts(template, &script, analysis);
        }
        analysis.declared_props = props;
        analysis.component_name = declared.name.map(|name| name.to_string().into());
        analysis.declared_emits = declared.emits.map(owned);
        let dynamic = dynamic_emit_facts(raw);
        if let Some(template) = text.filter(|_| !dynamic.literals.is_empty()) {
            analysis.event_literals_by_tag = tag_event_literals(template, &script);
        }
        analysis.dynamic_emits = dynamic.lines;
        analysis.event_literals = dynamic.literals;
        if let Some(template) = template {
            add_dynamic_components(analysis, template, &script);
        }
        add_reactive_triggers(index, analysis);
        let callbacks = extract_option_callbacks(&scripts_only, analysis);
        add_function_props(analysis, callbacks, "eventLiteralsByTag");
        add_passed_functions(raw, analysis);
        add_template_components(analysis);
        if let Some(text) = text {
            add_template_refs(&mut analysis.components, text, &script);
        }
    }));
    Some(Outcome::Read(prepared))
}

/// `<script src="./club.ts">` loads its script. What a template or a style is taken from is only named.
fn add_named_files<'t>(raw: &'t str, analysis: &mut Analysis<'t>) {
    let lines = LineStarts::of(raw);
    let tags = js_regex!(r#"<(script|template|style)\b([^>]*?)(?<![\w:@.-])src\s*=\s*(?:"([^"\n]+)"|'([^'\n]+)')[^>]*>"#, "gi");
    for tag in tags.match_all(raw) {
        let Some(source) = tag.first_of(3..=4).filter(|source| !js_regex!(r"^(?:[a-z][a-z0-9+.-]*:|\/\/)", "i").test(*source)) else { continue };
        if !tag.get(1).is_some_and(|name| name.eq_ignore_ascii_case("script")) {
            analysis.path_references.push(source.into());
        } else if !analysis.imports.iter().any(|import| import.source == source) {
            analysis.imports.push(Import { source: source.into(), line: lines.line(tag.start()), ..Default::default() });
        }
    }
}

/// The mixins that a component takes: what their modules have is in scope by its name. Whether there is one.
fn mark_mixins(imports: &mut [Import], mixins: &[&str]) -> bool {
    let takes = |import: &Import| !import.is_type && import.specifiers.iter().any(|name| mixins.contains(&&**name));
    let mut any = false;
    for import in imports.iter_mut().filter(|import| takes(import)) {
        any = true;
        if import.in_scope.is_none() {
            import.in_scope = Some(InScope { module: import.source.clone(), transitive: true, ..Default::default() });
        }
    }
    any
}

/// The functions that the components of the template are given: by their names, in lists and in objects, and those of what a
/// library has made. `left` are the properties of a component with mixins, which any other name can be one of.
fn add_given_functions<'t>(analysis: &mut Analysis<'t>, template: Template<'_, 't>, script: &str, left: Option<&[Text<'t>]>) {
    let methods = analysis.classes.iter().flat_map(|class| &class.methods);
    let own = analysis.functions.iter().chain(methods).map(|function| last_part(&function.name));
    let own: Names = own.collect();
    let is_own = |name: &str| own.contains(name);
    // A name that the script has as a key is its own data.
    let is_left = |name: &str| left.is_some_and(|props| !props.iter().any(|prop| prop == name) && !is_key(script, name));
    let mut given = vue_function_props(template, &|name| is_own(name) || js_regex!(r"^on[A-Z]\w*$").test(name) || is_left(name));
    let names: Vec<Text> = analysis.functions.iter().map(|function| function.name.clone()).collect();
    given.extend(vue_array_function_props(template.text, template.raw, script, &is_own, &names));

    let holders = Holders::of(analysis, library_holders_of);
    let locals = derived_template_locals(template.text, |name| holders.has(name));
    add_derived_library_members(&mut analysis.functions, &locals);
    for class in &mut analysis.classes {
        add_derived_library_members(&mut class.methods, &locals);
    }
    let libraries = Holders::of(analysis, library_holders_of);
    if !libraries.is_empty() {
        given.extend(library_object_props(&vue_function_props(template, &|name| libraries.has(name)), &|name| libraries.held(name)));
    }
    let maps = Holders::of(analysis, |functions| dispatch_map_holders_of(functions, &analysis.imports));
    if !maps.is_empty() {
        given.extend(dispatch_map_props(&vue_function_props(template, &|name| maps.has(name)), &|name| maps.held(name)));
    }
    let imported = written_imported_bindings(&analysis.imports);
    if !imported.is_empty() {
        let handed = vue_function_props(template, &|name| imported.contains_key(name) && !is_own(name) && !maps.has(name));
        given.extend(imported_map_props(&handed, &imported));
    }
    add_function_props(analysis, given, "pathReferences");
    analysis.slot_functions = slot_functions(template, &is_own);
}

fn last_part<'t>(name: &Text<'t>) -> Text<'t> {
    match name.rfind('.') {
        Some(dot) => name[dot + 1..].to_string().into(),
        None => name.clone(),
    }
}

/// `/(?:^|[^\w$.])name\s*:/`.
fn is_key(script: &str, name: &str) -> bool {
    places(script, name).any(|at| !script[..at].ends_with('.') && trim_start(&script[at + name.len()..]).starts_with(':'))
}

/// What the functions of a file hold, and what the methods of each of its classes do.
struct Holders<'t, H>(Vec<LookupMap<Text<'t>, Vec<H>>>);

impl<'t, H: Clone + PartialEq> Holders<'t, H> {
    fn of(analysis: &Analysis<'t>, held_by: impl Fn(&[Function<'t>]) -> LookupMap<Text<'t>, Vec<H>>) -> Self {
        let methods = analysis.classes.iter().map(|class| &class.methods);
        Holders([&analysis.functions].into_iter().chain(methods).map(|functions| held_by(functions)).collect())
    }

    fn is_empty(&self) -> bool {
        self.0.iter().all(LookupMap::is_empty)
    }

    fn has(&self, name: &str) -> bool {
        self.0.iter().any(|holders| holders.contains_key(name))
    }

    /// Each once.
    fn held(&self, name: &str) -> Option<Vec<H>> {
        let mut all: Vec<H> = Vec::new();
        for one in self.0.iter().filter_map(|holders| holders.get(name)).flatten() {
            if !all.contains(one) {
                all.push(one.clone());
            }
        }
        self.has(name).then_some(all)
    }
}

fn add_template_facts<'t>(template: Template<'_, 't>, script: &str, analysis: &mut Analysis<'t>) {
    let Template { raw, text, start, lines } = template;
    let loops = template_loop_variables(text, script).into_iter().map(|found| TemplateLoop {
        name: found.name.into(),
        source: found.source.into(),
        source_type: found.source_type.map(Into::into),
        line: lines.line(start + found.start),
        end_line: lines.line(start + found.end - 1),
    });
    analysis.template_loops = loops.collect();
    let switches = screen_switch_facts(text, lines.line(start), &analysis.imports, raw);
    if analysis.route_facts.is_empty() && !switches.is_empty() {
        analysis.order.push(("routeFacts", "templateLoops"));
    }
    analysis.route_facts.extend(switches);
}

/// `:on-confirm="saveClub"` hands a function on, as the script does that has no function around it. In one that has methods
/// they are those of the page already.
fn add_passed_functions<'t>(raw: &str, analysis: &mut Analysis<'t>) {
    let passed = vue_passed_function_props(&analysis.function_props);
    if passed.is_empty() || !js_regex!(r"<script\b[^>]*\bsetup\b", "i").test(raw) {
        return;
    }
    let setup = setup_function(analysis);
    for call in passed {
        if !setup.calls.iter().any(|known| known.line == call.line && known.name == call.name) {
            setup.calls.push(call);
        }
    }
}

/// What runs when a component is made. One whose script calls nothing gets it here.
pub fn setup_function<'a, 't>(analysis: &'a mut Analysis<'t>) -> &'a mut Function<'t> {
    let at = analysis.functions.iter().position(|function| function.name == SETUP).unwrap_or_else(|| {
        analysis.functions.insert(0, Function { end_line: 1, line: 1, ..Function::setup(Calls::default()) });
        0
    });
    &mut analysis.functions[at]
}

/// A script that takes mixins itself has their members by their names too, as a component has.
// port: src/extractors/plugins/javascript/vue-hooks.ts#withMixinScope@c1a179a76dc3
pub fn with_mixin_scope<'t>(prepared: Option<Outcome<'t>>, file: &File<'t>, language: &'static str) -> Option<Outcome<'t>> {
    let raw = file.text;
    if matches!(prepared, Some(Outcome::Skip(_))) || js_regex!(r"\.(?:vue|svelte|astro)$").test(file.path) || !js_regex!(r"\bmixins\s*:").test(raw) {
        return prepared;
    }
    then_finish(prepared, file, language, move |analysis, _| {
        mark_mixins(&mut analysis.imports, &read_vue_declarations(raw).mixins);
    })
}
