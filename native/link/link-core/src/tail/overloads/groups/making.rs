//! How the groups are made: every definition of every file under its symbol, then one overload for each declaration, then the
//! groups of the classes that several files hold.

use super::super::overload::{Applied, Body, EnclosingSpan, Line, Overload, OverloadId, Overloads, Param};
use super::super::Group;
use super::enclosed::{enclosed_methods, enclosing_spans};
use super::{Bound, Nested, State, WholeClass};
use crate::basics::arg_fit::Ranking;
use crate::basics::fit::passed_params;
use crate::basics::names::{before_last_point, without_spaces};
use crate::basics::overloads::arity_of;
use crate::classes::declaration::is_constructor;
use crate::contracts::class_type_parameters;
use crate::groups::add_once;
use crate::name_set::NameSet;
use crate::tables::class_nesting::class_holders;
use crate::tail::fanouts::requirement::{called_on_type, is_own_static};
use crate::type_files::inherits::holds_class;
use crate::{Cx, Res};
use link_api::{NumberSet, NumberTable, Run, Text};
use lookup::LookupMap;
use model::{said, CallFactsHas, ClassInfo, ClassInfoKind, FileId, FunctionInfo, FunctionInfoVisibility, Id, Language, Model, Num, ParamInfo, Str};
use std::cell::OnceCell;
use std::rc::Rc;

/// The place of an overload among those that are being made: the object of the TypeScript, which still changes.
type Draft = usize;

/// The groups while they are made. A draft that several lists hold is one, so what the merging writes into it is in all of them.
struct Making<'s, 'r, 'm> {
    cx: Cx<'r, 'm>,
    state: &'s mut State<'m>,
    drafts: Vec<Overload<'m>>,
    groups: NumberTable<(FileId, Text), Vec<Draft>>,
    /// By the group of a part of a class: which files declare its methods, each once, and the methods with no known declaration.
    parts: NumberTable<(FileId, Text), Part>,
}

#[derive(Default)]
struct Part {
    declaring: Vec<FileId>,
    unpaired: Vec<Draft>,
}

/// What the language of a file says of the overloads in it.
struct Rules<'m> {
    file: FileId,
    language: Language,
    /// A call may pass the receiver of an extension as its first argument.
    receiver_passed: bool,
    /// An argument list may be handed to the result of a call.
    results_applied: bool,
    /// An argument is boxed only where no overload takes it as it is.
    boxes_last: bool,
    type_key: Option<Language>,
    strict: bool,
    ranked: Ranking<'m>,
    explicit: bool,
}

/// A definition with what is known of it from where it stands.
#[derive(Clone, Copy)]
struct Defined<'d, 'm> {
    function: &'m FunctionInfo,
    owner: Option<&'m ClassInfo>,
    labelled: bool,
    /// The type parameters of the classes around that of the definition.
    outer_names: &'d [Str],
    enclosed: bool,
    within: Option<EnclosingSpan>,
    span: Option<(u32, u32)>,
    local: Option<(u32, u32)>,
}

impl<'m> Defined<'_, 'm> {
    fn of(function: &'m FunctionInfo, owner: Option<&'m ClassInfo>, labelled: bool) -> Self {
        Defined { function, owner, labelled, outer_names: &[], enclosed: false, within: None, span: None, local: None }
    }
}

impl<'m> State<'m> {
    /// Reads every file. The overloads go into `overloads`, which nothing asks before.
    pub(in crate::tail::overloads) fn new(cx: Cx<'_, 'm>, overloads: &Overloads<'m>) -> Res<Self> {
        let mut state = State::default();
        let mut making = Making { cx, state: &mut state, drafts: Vec::new(), groups: NumberTable::default(), parts: NumberTable::default() };
        for file in cx.run.files() {
            making.read(file.file_path)?;
        }
        making.merge()?;
        making.finish(overloads);
        Ok(state)
    }
}

impl<'m> Making<'_, '_, 'm> {
    fn rules(&self, file: FileId) -> Rules<'m> {
        let run = self.cx.run;
        let language = run.language_of(file);
        let facts = run.call_facts(language);
        let states = |flag: fn(&model::CallFacts) -> Option<bool>| facts.and_then(flag) == Some(true);
        Rules {
            file,
            language,
            receiver_passed: !states(|calls| calls.receiver_never_passed),
            results_applied: facts.is_some_and(|calls| calls.result_application.is_some()),
            boxes_last: run.gives_for_calls(language, CallFactsHas::ValueForm),
            type_key: run.gives_for_calls(language, CallFactsHas::OverloadTypeKey).then_some(language),
            strict: states(|calls| calls.strict_arity),
            ranked: Ranking::of(facts),
            explicit: states(|calls| calls.explicit_specializations),
        }
    }

    /// The definitions of a file (`for (const a of analyses)`, symbol-linker.ts:2632).
    fn read(&mut self, file: FileId) -> Res<()> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        if run.call_facts(run.language_of(file)).is_some_and(|calls| calls.no_overloads == Some(true)) {
            return Ok(());
        }
        let rules = self.rules(file);
        let labels_bind = self.cx.labels_bind(file);
        self.read_functions(&rules, labels_bind)?;
        let classes = run.analysis(file).classes.of(model);
        let mut seen: NumberSet<Text> = NumberSet::default();
        let twins: NumberSet<Text> = classes.iter().map(|class| run.class_name(class)).filter(|name| !seen.insert(*name)).collect();
        let holders = OnceCell::new();
        // A class inside a generic one writes the type parameters of that one as placeholders too.
        let generic: Vec<(&ClassInfo, &[Str])> =
            classes.iter().map(|class| (class, class_type_parameters(run, class).of(model))).filter(|(_, names)| !names.is_empty()).collect();
        for (at, class) in classes.iter().enumerate() {
            let is_twin = twins.contains(&run.class_name(class));
            let span = is_twin.then_some((class.line, class.end_line));
            let local =
                if is_twin { holders.get_or_init(|| class_holders(model, run.analysis(file)))[at].map(|holder| (holder.line, holder.end_line)) } else { None };
            let outer_names: Vec<Str> = match rules.ranked.ranks() {
                true => Vec::new(),
                false => generic.iter().filter(|(around, _)| holds_class(around, class)).flat_map(|(_, names)| *names).copied().collect(),
            };
            self.read_class(&rules, class, Around { labels_bind, outer_names: &outer_names, span, local })?;
        }
        Ok(())
    }

    /// The functions of no class. One that stands in another is that scope's own, and no overload of its namesakes.
    fn read_functions(&mut self, rules: &Rules<'m>, labelled: bool) -> Res<()> {
        let (cx, file) = (self.cx, rules.file);
        let model = cx.run.model();
        let functions = cx.run.analysis(file).functions;
        let mut seen: NumberSet<Text> = NumberSet::default();
        let nested: NumberSet<Id<FunctionInfo>> = match functions.of(model).iter().any(|function| !seen.insert(function.name.into())) {
            true => {
                let nodes = cx.nested_scopes_of(file).map_or(&[][..], |scopes| &scopes.nodes);
                nodes.iter().filter(|node| node.parent.is_some()).map(|node| node.function).collect()
            }
            false => NumberSet::default(),
        };
        for id in functions.ids() {
            let function = id.of(model);
            let (name, line, is_nested) = (Text::from(function.name), function.line, nested.contains(&id));
            let of_scope = function.local_to(model).is_some();
            if of_scope {
                self.state.scope_bound.insert((file, name, line, Bound::Line));
            }
            // On a line that several share the column says which one is meant.
            if let Some(column) = function.column(model).filter(|_| of_scope || is_nested) {
                self.state.scope_bound.insert((file, name, line, Bound::At(column.get())));
                self.state.scope_bound.insert((file, name, line, Bound::SomeColumn));
            }
            if is_nested {
                let own = function.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true));
                let (min, max) = arity_of(model, own, function.variadic(model) == Some(true));
                let receiver = rules.receiver_passed && receiver_of(model, function).is_some();
                self.state.same_line_nested.entry((file, name, line)).or_default().push(Nested { min, max, receiver });
                continue;
            }
            self.add(rules, file, name, Defined::of(function, None, labelled));
            let member = function.paired_with(model).and_then(|pair| said(pair.of(model).member));
            let owner = match member {
                Some(member) => self.declaring_class(function, cx.run.text(member))?,
                None => None,
            };
            self.add_declared(rules, member.map_or(name, Text::from), Defined::of(function, owner, labelled))?;
        }
        Ok(())
    }

    /// The class that declares the function as this member of it, in the file of the declaration.
    fn declaring_class(&self, function: &FunctionInfo, member: &str) -> Res<Option<&'m ClassInfo>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let Some(pair) = function.paired_with(model) else { return Ok(None) };
        let Some(file) = run.file(run.text(pair.of(model).file)) else { outside!(2656) };
        let parts = self.cx.class_parts_named(file).of_text(&run.texts, before_last_point(member));
        Ok(parts.map(|class| class.of(model)).find(|class| class.extension.is_none()))
    }

    fn read_class(&mut self, rules: &Rules<'m>, class: &'m ClassInfo, around: Around) -> Res<()> {
        let (run, model, file) = (self.cx.run, self.cx.run.model(), rules.file);
        let calls = run.call_facts(rules.language);
        let class_name = run.class_name(class);
        let methods = class.methods.of(model);
        let enclosed = enclosed_methods(model, class);
        let within = match calls.is_some_and(|calls| calls.enclosed_methods_are_local == Some(true)) {
            true => enclosing_spans(model, class, &enclosed),
            false => vec![None; methods.len()],
        };
        // A property that holds a function is called with no labels: its type has no names for the parameters.
        let callable: NameSet =
            class.properties.of(model).iter().filter(|p| around.labels_bind && p.callable(model).is_some()).map(|p| p.name.into()).collect();
        // What an interface requires and the body that an extension of it gives that are one member.
        let bodies = if class.kind == Some(ClassInfoKind::Interface) { default_bodies(run, file, class) } else { Vec::new() };
        let owned = |function, labelled| Defined { span: around.span, local: around.local, ..Defined::of(function, Some(class), labelled) };
        for (at, method) in methods.iter().enumerate() {
            if !bodies.is_empty() && bodies.contains(&member_signature(run, method)) {
                continue;
            }
            let name = run.texts.member(class_name, method.name);
            let labelled = around.labels_bind && !callable.contains(method.name.into());
            let defined = Defined { outer_names: around.outer_names, enclosed: enclosed[at], within: within[at], ..owned(method, labelled) };
            let own = self.add(rules, file, name, defined);
            if class.extension.is_some() {
                let declaring = self.add_declared(rules, name, Defined::of(method, Some(class), labelled))?;
                let part = self.parts.get_or_set((file, name), Part::default);
                match (method.paired_with(model), declaring) {
                    (Some(_), declaring) => add_once(&mut part.declaring, declaring.unwrap_or(file)),
                    (None, _) => part.unpaired.push(own),
                }
            }
        }
        for method in class.declared_members(model).unwrap_or_default().of(model).iter().filter(|method| method.templated(model).is_none()) {
            let draft = self.add(rules, file, run.texts.member(class_name, method.name), owned(method, false));
            let only = match method.params.of(model) {
                [only] => said(only.r#type),
                _ => None,
            };
            let copies = match (only, rules.type_key) {
                (Some(only), Some(language)) if is_constructor(run, method, class) => {
                    self.state.type_key(self.cx, language, only.into())? == self.state.type_key(self.cx, language, class_name)?
                }
                _ => false,
            };
            self.drafts[draft].bodyless = true;
            self.drafts[draft].copies = copies;
        }
        if let Some(constructor) = methods.iter().find(|method| is_constructor(run, method, class)) {
            self.state.constructors.set((file, class_name), run.texts.member(class_name, constructor.name));
        }
        Ok(())
    }

    /// Puts the definition at the end of a group of `file` (`add`, symbol-linker.ts:2544).
    fn add(&mut self, rules: &Rules<'m>, file: FileId, name: Text, defined: Defined<'_, 'm>) -> Draft {
        let (cx, model) = (self.cx, self.cx.run.model());
        let run = cx.run;
        let Defined { function, owner, labelled, outer_names, enclosed, within, span, local } = defined;
        let params: Vec<&ParamInfo> = passed_params(model, function.params).collect();
        let states_rest = function.variadic(model) == Some(true);
        let (min, max) = arity_of(model, params.iter().copied(), states_rest);
        let receiver_param = receiver_of(model, function).filter(|_| rules.receiver_passed);
        let own_names = function.type_parameter_names(model).map_or(&[][..], |names| names.of(model));
        let space = function.namespace(model).or(function.scope_namespace(model)).filter(|_| owner.is_none());
        let namespace = space.map(|space| cx.without_inline_namespaces(run.language_of(file), run.text(space))).filter(|space| !space.is_empty());
        let pair = function.paired_with(model).map(|pair| pair.of(model));
        let lists = match function.param_lists(model).map(Num::get).filter(|lists| *lists > 0) {
            None if rules.results_applied && function.getter(model).is_some() && function.params.of(model).is_empty() => Some(0),
            lists => lists,
        };
        let result = match function.declared_return_type(model).or(function.return_type) {
            _ if !rules.results_applied => Applied::Never,
            Some(result) => Applied::Result(result.into()),
            None => Applied::Unstated,
        };
        let class_parameters = owner.filter(|class| rules.ranked.ranks() && class.type_parameters(model).is_none_or(|names| names.of(model).is_empty()));
        let class_parameters = class_parameters.and_then(|class| Some((class.type_parameter_names(model)?.of(model), run.class_name(class))));
        self.drafts.push(Overload {
            file,
            line: Line::of(function.line),
            function,
            min,
            max,
            variadic: states_rest || params.iter().any(|param| param.variadic(model) == Some(true)),
            stated: !params.is_empty(),
            receiver: receiver_param.is_some(),
            receiver_param,
            params: params.into_iter().map(Param::Declared).collect(),
            lists,
            result,
            type_key: rules.type_key,
            strict: rules.strict,
            ranked: rules.ranked,
            explicit: rules.explicit,
            object_binding: pair.and_then(|pair| pair.object_binding).or(function.object_binding(model)),
            namespace: namespace.map(|space| run.texts.keep(&space)),
            type_parameters: type_parameters_of(model, own_names, owner, rules.ranked, outer_names),
            class_parameters: class_parameters.filter(|(names, _)| !names.is_empty()),
            own_type_parameters: if rules.boxes_last { own_names } else { &[] },
            package_only: rules.boxes_last && function.visibility == Some(Some(FunctionInfoVisibility::Package)),
            of_interface_only: rules.boxes_last && is_own_static(run, function) && owner.is_some_and(|class| class.kind == Some(ClassInfoKind::Interface)),
            span,
            local,
            enclosed,
            within,
            labelled,
            private: owner.is_some() && function.visibility == Some(Some(FunctionInfoVisibility::Private)),
            class_level: owner.is_some() && function.class_level(model).is_some(),
            on_class: called_on_type(run, function),
            defined: None,
            twins: Vec::new(),
            declared_at: pair.filter(|pair| run.file(run.text(pair.file)) == Some(file)).map(|pair| pair.line),
            bodyless: false,
            copies: false,
        });
        let draft = self.drafts.len() - 1;
        self.groups.get_or_set((file, name), Vec::new).push(draft);
        draft
    }

    /// A definition whose declaration stands in another file is an overload of that file's group too, on the line of the
    /// declaration (`addDeclared`, symbol-linker.ts:2589): the calls of a header choose among its declarations. Gives that file.
    fn add_declared(&mut self, rules: &Rules<'m>, name: Text, defined: Defined<'_, 'm>) -> Res<Option<FileId>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let Some(pair) = defined.function.paired_with(model).map(|pair| pair.of(model)) else { return Ok(None) };
        let Some(file) = run.file(run.text(pair.file)) else { outside!(2591) };
        if file == rules.file {
            return Ok(None);
        }
        let draft = self.add(rules, file, name, defined);
        let symbol = said(pair.member).map(|_| defined.function.name.into());
        let declared = &mut self.drafts[draft];
        declared.line = Line::of(pair.line);
        declared.defined = Some(Body { file: rules.file, line: defined.function.line, symbol });
        declared.declared_at = None;
        Ok(Some(file))
    }

    /// Several bodies of one declaration are one overload, held by the body in the file that declares it where there is one
    /// (symbol-linker.ts:2712).
    fn merge(&mut self) -> Res<()> {
        let keys: Vec<(FileId, Text)> = self.groups.rows().iter().map(|(key, _)| *key).collect();
        for key in keys {
            let list = self.groups.get(key).map_or(&[][..], Vec::as_slice);
            if !list.iter().any(|at| self.drafts[*at].defined.is_some() || self.drafts[*at].bodyless) {
                continue;
            }
            let list = list.to_vec();
            let mut by_declaration: LookupMap<(u32, String), Draft> = LookupMap::default();
            for at in &list {
                if let Some(line) = self.drafts[*at].declared_at {
                    by_declaration.insert((line, self.types_of(*at)?), *at);
                }
            }
            let mut merged = Vec::with_capacity(list.len());
            for at in list {
                let Some(body) = self.drafts[at].defined else {
                    merged.push(at);
                    continue;
                };
                let declaration = (self.drafts[at].line.line, self.types_of(at)?);
                match by_declaration.get(&declaration) {
                    Some(first) => self.drafts[*first].twins.push(body),
                    None => {
                        merged.push(at);
                        by_declaration.insert(declaration, at);
                    }
                }
            }
            self.part_lines(&merged);
            self.groups.set(key, merged);
        }
        Ok(())
    }

    /// The types of the parameters, as two declarations on one line differ by them (`keyed`, symbol-linker.ts:2716).
    fn types_of(&self, draft: Draft) -> Res<String> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let overload = &self.drafts[draft];
        let mut types = String::new();
        for (at, param) in passed_params(model, overload.function.params).enumerate() {
            if at > 0 {
                types.push(',');
            }
            let written = param.type_as_written.filter(|written| run.text(*written).contains('*')).or(param.r#type);
            match (said(param.r#type).and(said(written)), overload.type_key) {
                (Some(written), Some(language)) => types += run.texts.get(self.state.type_key(self.cx, language, written.into())?),
                (Some(written), None) => types += run.text(written),
                (None, _) => types.push('?'),
            }
        }
        Ok(types)
    }

    /// A choice names an overload by its line. A declaration that shares it with another overload stands past every line instead:
    /// no link stays there, it moves to the body or to the class.
    fn part_lines(&mut self, merged: &[Draft]) {
        let rests = |overload: &Overload| overload.defined.is_none() && !overload.bodyless;
        let mut taken: NumberSet<Line> = merged.iter().map(|at| &self.drafts[*at]).filter(|overload| rests(overload)).map(|overload| overload.line).collect();
        for at in merged {
            let overload = &mut self.drafts[*at];
            if rests(overload) {
                continue;
            }
            while !taken.insert(overload.line) {
                overload.line.past += 2;
            }
        }
    }

    /// The groups as they stay: those of the whole classes, the constructors that are alone, then all that have a choice in them.
    fn finish(self, overloads: &Overloads<'m>) {
        let Making { cx, state, drafts, groups, parts } = self;
        let mut numbers: Vec<Option<OverloadId>> = vec![None; drafts.len()];
        let mut number = |at: Draft| *numbers[at].get_or_insert_with(|| overloads.add(drafts[at].clone()));
        // A link onto the body of a part chooses among what the class declares, the bodies of its other parts among them, and the
        // part's own methods whose declaration is not known. These stand past every line of the declaring file.
        for ((of, symbol), Part { declaring, unpaired }) in parts.rows() {
            let [file] = declaring[..] else { continue };
            let whole = groups.get((file, *symbol)).map_or(&[][..], Vec::as_slice);
            let own = groups.get((*of, *symbol)).map_or(0, Vec::len);
            if whole.iter().any(|at| drafts[*at].span.is_some()) || whole.len() + unpaired.len() <= own {
                continue;
            }
            let mut list: Vec<OverloadId> = whole.iter().map(|at| number(*at)).collect();
            list.extend(unpaired.iter().map(|at| {
                let part = &drafts[*at];
                let line = Line { past: part.line.past + 1, line: part.line.line };
                overloads.add(Overload { line, defined: Some(Body { file: part.file, line: part.line.line, symbol: None }), ..part.clone() })
            }));
            state.whole_class.set((*of, *symbol), WholeClass { file, list: list.into() });
        }
        // One definition is a group only where its count is checked, where its labels bind, or where a call outside the method
        // around it does not reach it. One that the file only declares has no body there that a link rests on.
        let is_lone = |list: &[Draft]| {
            let [first] = list[..] else { return false };
            let first = &drafts[first];
            (!first.strict && first.within.is_none() && !first.labelled) || first.defined.is_some()
        };
        let mut group = |list: &[Draft]| -> Group { list.iter().map(|at| number(*at)).collect() };
        for ((file, _), constructor) in state.constructors.rows() {
            let key = (*file, *constructor);
            let copied = || cx.run.call_facts(cx.run.language_of(*file)).is_some_and(|calls| calls.implicit_copies == Some(true));
            if let Some(list) = groups.get(key).filter(|list| is_lone(list) && copied()) {
                state.lone_constructors.set(key, group(list));
            }
        }
        for (key, list) in groups.rows().iter().filter(|(_, list)| !is_lone(list)) {
            state.overloads.set(*key, group(list));
        }
    }
}

/// What the methods of a class share.
#[derive(Clone, Copy)]
struct Around<'d> {
    labels_bind: bool,
    outer_names: &'d [Str],
    span: Option<(u32, u32)>,
    local: Option<(u32, u32)>,
}

fn receiver_of<'m>(model: &'m Model, function: &FunctionInfo) -> Option<&'m ParamInfo> {
    function.params.of(model).iter().find(|param| param.is_receiver(model) == Some(true))
}

/// The type parameters whose placeholders the parameters of an overload may write: those of its class, but for the names that a
/// language which ranks binds by their places, those of the classes around it, and its own. None where there are none.
// port: src/core/symbol-linker.ts#typeParametersOf@d525b8610e45
fn type_parameters_of(model: &Model, own: &[Str], owner: Option<&ClassInfo>, ranked: Ranking, outer: &[Str]) -> Option<Rc<NameSet>> {
    let named = |class: &ClassInfo| class.type_parameters(model).or_else(|| class.type_parameter_names(model).filter(|_| !ranked.ranks()));
    let of_class = owner.and_then(named).map_or(&[][..], |names| names.of(model));
    if of_class.is_empty() && outer.is_empty() && own.is_empty() {
        return None;
    }
    Some(Rc::new(of_class.iter().chain(outer).chain(own).map(|name| Text::from(*name)).collect()))
}

/// The name of a member with the labels and the written types of its parameters: what tells the body of a requirement from an
/// overload of it.
// port: src/core/symbol-linker.ts#memberSignature@52c7ebcb2d80
fn member_signature(run: &Run, method: &FunctionInfo) -> String {
    let model = run.model();
    let mut signature = format!("{}(", run.text(method.name));
    for (at, param) in method.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true)).enumerate() {
        let written = param.type_as_written.or(param.r#type).map_or("", |written| run.text(written));
        signature += if at > 0 { "," } else { "" };
        signature += run.text(param.argument_label.unwrap_or(param.name));
        signature.push(':');
        signature += &without_spaces(written);
    }
    signature.push(')');
    signature
}

/// The signatures of the members that an extension of the interface in the same file declares: the bodies of its requirements.
// port: src/core/symbol-linker.ts#defaultBodies@fad908a03728
fn default_bodies(run: &Run, file: FileId, interface: &ClassInfo) -> Vec<String> {
    let (model, name) = (run.model(), run.class_name(interface));
    let is_part = |part: &&ClassInfo| !std::ptr::eq(*part, interface) && part.extension.is_some() && run.class_name(part) == name;
    let parts = run.analysis(file).classes.of(model).iter().filter(is_part);
    parts.flat_map(|part| part.methods.of(model)).map(|method| member_signature(run, method)).collect()
}
