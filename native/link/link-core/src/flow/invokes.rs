//! The calls that invoke a value, and how far a name may say where they go.

use super::callable::FieldCall;
use crate::shape::SETUP;
use crate::tables::{CallSite, InvokeSites, InvokeVerdict, TypeRef};
use crate::{Cx, Res};
use link_api::{ByText, NumberMap, NumberTable, Text};
use link_shared::written::is_one_word;
use model::{ClassInfo, DeclarationSpan, FileAnalysis, FileId, FunctionInfo, Id, List, ValueCell, ValueFlowFact};

/// A function, a method or the code outside functions, with those of its facts that count here: what it writes into a cell,
/// and what it invokes.
struct Scope<'m> {
    symbol: Text,
    function: Option<Id<FunctionInfo>>,
    class: Option<&'m ClassInfo>,
    /// Only a seed or a copy says what a cell holds. The result of a call is a value that the facts do not follow.
    writes: Vec<&'m ValueCell>,
    invokes: Vec<Invoke>,
}

/// A call that runs what a cell holds.
struct Invoke {
    name: Text,
    member: Option<Text>,
    call: Text,
    line: u32,
    /// The declaration that the called name is bound to.
    declared: Option<Id<DeclarationSpan>>,
    rule: Rule,
}

/// A call `x.kick()` that runs what the field `kick` of the object holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct FieldInvoke {
    pub receiver: Text,
    pub member: Text,
    /// The call as it is written.
    pub call: Text,
    pub line: u32,
}

/// What a fact says beside the cell.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Rule {
    /// The plain question: who writes the cell?
    Written,
    /// The cell is that of an object of the module.
    OfModule,
    /// The declaration is nearer than the cell of the module.
    Nearer,
    /// The call cannot be followed.
    Unresolved,
    /// A file beside this one may declare the name for the package. Nothing is said of it.
    OfPackage,
}

/// Names that are only asked for.
type Names = NumberTable<Text, ()>;

/// Who writes a member. `None` once the class of a writer is not known, else the classes that declare it and write it in
/// themselves.
type Writers = NumberMap<Text, Option<Vec<Text>>>;

/// The files that write a member of an object: by the name of the object and the first name of the member.
type WrittenPairs = NumberMap<(Text, Text), Vec<FileId>>;

impl<'m> Cx<'_, 'm> {
    fn is_receiver(self, name: Text) -> bool {
        matches!(self.run.texts.get(name), "this" | "self")
    }

    /// The first name of a member (`home` of `home.club`).
    fn first_of(self, member: Text) -> Text {
        self.run.texts.keep(self.run.texts.get(member).split('.').next().unwrap_or_default())
    }

    /// Whether a fact of the file counts: one on a value whose type the file cannot judge does only where that type is a function.
    // port: src/core/value-flow.ts#gated@dc99e26f7e27
    pub(crate) fn fact_counts(self, file: FileId, fact: &ValueFlowFact) -> Res<bool> {
        let model = self.run.model();
        let if_function = match fact {
            ValueFlowFact::Copy(copy) => copy.of(model).if_fn_type,
            ValueFlowFact::Invoke(invoke) => invoke.of(model).if_fn_type,
            _ => None,
        };
        if_function.map_or(Ok(true), |written| self.is_function_type(file, written.into()))
    }

    /// Takes in what these facts of the scope write and invoke.
    fn add_facts(self, file: FileId, facts: List<ValueFlowFact>, scope: &mut Scope<'m>) -> Res<()> {
        let model = self.run.model();
        for fact in facts.of(model) {
            if !self.fact_counts(file, fact)? {
                continue;
            }
            match fact {
                ValueFlowFact::Seed(seed) => scope.writes.push(seed.of(model).to.of(model)),
                ValueFlowFact::Copy(copy) => scope.writes.push(copy.of(model).to.of(model)),
                ValueFlowFact::Invoke(invoke) => {
                    let invoke = invoke.of(model);
                    let cell = invoke.cell.of(model);
                    let rule = if cell.package(model).is_some() {
                        Rule::OfPackage
                    } else if invoke.unresolved.is_some() {
                        Rule::Unresolved
                    } else if cell.member.is_some() {
                        if invoke.held.is_some() {
                            Rule::OfModule
                        } else {
                            Rule::Written
                        }
                    } else if invoke.nearer.is_some() && invoke.declared.is_some() {
                        Rule::Nearer
                    } else {
                        Rule::Written
                    };
                    let (name, member) = (cell.name.into(), cell.member.map(Text::from));
                    scope.invokes.push(Invoke { name, member, call: invoke.call.into(), line: invoke.line, declared: invoke.declared, rule });
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// The calls `x.kick()` of the function where the class of `x` declares `kick` as a field that can be called: they run what
    /// was put there. A call that a fact names already (`stated`, by its text and its line) is left to that.
    // port: src/core/value-flow.ts#fieldInvokes@f30eaaef8766
    pub(crate) fn field_invokes(self, file: FileId, symbol: Text, function: &FunctionInfo, stated: impl Fn(Text, u32) -> bool) -> Res<Vec<FieldInvoke>> {
        let (run, model) = (self.run, self.run.model());
        let (fields, mut found) = (self.callable_fields(), Vec::<FieldInvoke>::new());
        if fields.is_empty() {
            return Ok(found);
        }
        for call in function.calls.of(model) {
            if call.bound_locally(model).is_some() || call.passed(model).is_some() || call.read.is_some() {
                continue;
            }
            let Some((receiver, member)) = run.text(call.name).split_once('.') else { continue };
            // `x.kick.call()` runs it too.
            let member = member.strip_suffix(".call").unwrap_or(member);
            if !is_one_word(receiver) {
                continue;
            }
            let Some(member) = run.texts.find(member).filter(|member| fields.contains(*member) && !run.texts.get(*member).contains('.')) else { continue };
            let (name, line) = (call.name.into(), call.line);
            if member == Text::EMPTY || stated(name, line) || found.iter().any(|one| one.call == name && one.line == line) {
                continue;
            }
            let receiver = run.texts.keep(receiver);
            if self.callable_owner(FieldCall { file, symbol, receiver, member })?.is_some() {
                found.push(FieldInvoke { receiver, member, call: name, line });
            }
        }
        Ok(found)
    }

    fn add_field_invokes(self, file: FileId, function: &FunctionInfo, scope: &mut Scope<'m>) -> Res<()> {
        let stated = |call, line| scope.invokes.iter().any(|stated| stated.call == call && stated.line == line);
        for FieldInvoke { receiver, member, call, line } in self.field_invokes(file, scope.symbol, function, stated)? {
            scope.invokes.push(Invoke { name: receiver, member: Some(member), call, line, declared: None, rule: Rule::Written });
        }
        Ok(())
    }

    /// The class of the file that a closure is written in. The closure is a function of its own.
    // port: src/core/value-flow.ts#closureClassOf@3cfe4fd36f5f
    pub(crate) fn closure_class(self, file: &FileAnalysis, function: &FunctionInfo) -> Option<Id<ClassInfo>> {
        let (run, model) = (self.run, self.run.model());
        let within = function.enclosing_class(model).filter(|class| model::says(*class))?;
        file.classes.ids().find(|class| run.class_name(class.of(model)) == Text::from(within))
    }

    /// The scopes of a file, in the order functions, methods, code outside functions. That code is a function where the reader
    /// made one of it.
    // port: src/core/value-flow.ts#scopesOf@641750cfda83
    fn value_scopes(self, file: &'m FileAnalysis) -> Res<Vec<Scope<'m>>> {
        let (run, model) = (self.run, self.run.model());
        let (path, module) = (file.file_path, file.module_value_flow.unwrap_or_default());
        let classes = file.classes.of(model);
        let scope = |symbol, function, class| Scope { symbol, function, class, writes: Vec::new(), invokes: Vec::new() };
        let setup = file.functions.ids().find(|function| run.text(function.of(model).name) == SETUP);
        let mut scopes = Vec::new();
        for id in file.functions.ids() {
            let function = id.of(model);
            let class = self.closure_class(file, function).map(|class| class.of(model));
            let mut of = scope(function.name.into(), Some(id), class);
            self.add_facts(path, function.value_flow.unwrap_or_default(), &mut of)?;
            if setup == Some(id) {
                self.add_facts(path, module, &mut of)?;
            }
            self.add_field_invokes(path, function, &mut of)?;
            scopes.push(of);
        }
        for class in classes {
            for id in class.methods.ids() {
                let method = id.of(model);
                let symbol = format!("{}.{}", run.texts.get(run.class_name(class)), run.text(method.name));
                let mut of = scope(run.texts.keep(&symbol), Some(id), Some(class));
                self.add_facts(path, method.value_flow.unwrap_or_default(), &mut of)?;
                self.add_field_invokes(path, method, &mut of)?;
                scopes.push(of);
            }
        }
        if setup.is_none() && !module.is_empty() {
            let mut of = scope(run.texts.keep(SETUP), None, None);
            self.add_facts(path, module, &mut of)?;
            scopes.push(of);
        }
        Ok(scopes)
    }

    /// Whether the member of the object is written in the file, or in the one that the object is imported from, under the name it
    /// has there.
    fn is_held(self, pairs: &WrittenPairs, file: FileId, name: Text, member: Text) -> Res<bool> {
        let key = self.first_of(member);
        let writes = |name: Text, file: FileId| pairs.get(&(name, key)).is_some_and(|files| files.contains(&file));
        if writes(name, file) {
            return Ok(true);
        }
        let Some(from) = self.import_binding(file, name, |import| !import.is_type) else { return Ok(false) };
        let Some(target) = self.resolve_import_source(file, self.run.text(from.source), None)? else { return Ok(false) };
        Ok(writes(self.own_value(from.aliases(self.run.model()), name).unwrap_or(name), target))
    }

    /// The names that the file imports as values. A path through one of them names a declaration, which the name tiers find.
    fn imported_values(self, file: FileId) -> Names {
        let model = self.run.model();
        let mut names = NumberTable::default();
        for import in self.run.imports_of(file).iter().filter(|import| !import.is_type && import.executes(model).is_none()) {
            self.run.specifiers(import).iter().for_each(|name| names.set(name, ()));
            for alias in import.aliases(model).iter().flat_map(|aliases| aliases.rows(model)) {
                names.set(alias.key.into(), ());
            }
        }
        names
    }
}

/// Two facts of one call as one: `suppress` wins, a field holds only where both name it, declarations only where both name
/// some, else the file bounds the call.
// port: src/core/value-flow.ts#mergedVerdict@274fc0c1ed38
// port: src/core/value-flow.ts#isFieldVerdict@d25309e29d34
pub(crate) fn merged(held: InvokeVerdict, said: InvokeVerdict) -> InvokeVerdict {
    use InvokeVerdict::{Field, SameFile, Spans, Suppress};
    match (held, said) {
        (Suppress, _) | (_, Suppress) => Suppress,
        (held @ Field { .. }, said) => {
            if held == said {
                held
            } else {
                Suppress
            }
        }
        (_, Field { .. }) => Suppress,
        (SameFile, _) | (_, SameFile) => SameFile,
        (Spans(mut held), Spans(said)) => {
            held.extend(said);
            Spans(held)
        }
    }
}

/// `valueFlowInvokeSites`: the calls that a fact says invoke a value, and how far the name tiers may resolve each.
///
/// - `Suppress`: not at all. A parameter or a cell that something writes is what the call runs, and no namesake elsewhere.
/// - `SameFile` or `Spans`: a plain name that nothing writes, so the facts do not follow its value. It links inside its file, or
///   to what is written at its declaration where the fact states that.
/// - `Field`: classes write the field only in themselves, and the class of the receiver is known and none of them.
///
/// A member that nothing writes says nothing, and the name tiers have the call. The files that have a call go into
/// `InvokeSites.files`, in the order of the calls.
// port: src/core/value-flow.ts#valueFlowInvokeSites@717e0840cdc2
// port: src/core/value-flow.ts#callSiteKey@7ddf085231a9
pub(crate) fn invoke_sites(cx: Cx) -> Res<InvokeSites> {
    let twins = cx.tables.line_twins.as_ref().expect("made where a file states how values flow");
    sites_by(cx, |symbol, function| twins.id_of(symbol, function))
}

/// The same, where `id_of` gives the symbol by which the calls of a scope are known.
pub(super) fn sites_by(cx: Cx, id_of: impl Fn(Text, Option<Id<FunctionInfo>>) -> Text) -> Res<InvokeSites> {
    let (run, model) = (cx.run, cx.run.model());
    let scopes: Vec<(FileId, Vec<Scope>)> = run.files().iter().map(|file| Ok((file.file_path, cx.value_scopes(file)?))).collect::<Res<_>>()?;
    let (writers, pairs) = who_writes(cx, &scopes);
    let mut found = InvokeSites::default();
    for (file, scopes) in scopes.iter().filter(|(_, scopes)| scopes.iter().any(|scope| !scope.invokes.is_empty())) {
        let imported = cx.imported_values(*file);
        let of_module = |scope: &Scope, cell: &ValueCell| {
            cell.module(model) == Some(true) || scope.function.is_none_or(|function| run.text(function.of(model).name) == SETUP)
        };
        let mut module_writes = NumberTable::default();
        for scope in scopes {
            scope.writes.iter().filter(|cell| of_module(scope, cell)).for_each(|cell| module_writes.set(Text::from(cell.name), ()));
        }
        for scope in scopes {
            for invoke in scope.invokes.iter().filter(|invoke| invoke.rule != Rule::OfPackage) {
                let Some(said) = verdict(cx, *file, scope, invoke, [&imported, &module_writes], (&writers, &pairs))? else { continue };
                let site = CallSite { file: *file, symbol: id_of(scope.symbol, scope.function), line: invoke.line, call: invoke.call };
                let said = match found.sites.get(site) {
                    Some(held) => merged(held.clone(), said),
                    None => said,
                };
                found.sites.set(site, said);
                found.files.set(*file, ());
            }
        }
    }
    Ok(found)
}

/// What the scopes write into members.
fn who_writes(cx: Cx, scopes: &[(FileId, Vec<Scope>)]) -> (Writers, WrittenPairs) {
    let (mut writers, mut pairs) = (Writers::default(), WrittenPairs::default());
    for (file, scopes) in scopes {
        for scope in scopes {
            for (cell, member) in scope.writes.iter().filter_map(|cell| Some((cell, Text::from(cell.member?)))) {
                let declares = |class: &&ClassInfo| class.properties.of(cx.run.model()).iter().any(|field| field.name == member);
                let own = scope.class.filter(|_| cx.is_receiver(cell.name.into())).filter(declares).map(|class| cx.run.class_name(class));
                match own {
                    None => _ = writers.insert(member, None),
                    Some(own) => {
                        if let Some(classes) = writers.entry(member).or_insert_with(|| Some(Vec::new())).as_mut().filter(|classes| !classes.contains(&own)) {
                            classes.push(own);
                        }
                    }
                }
                let files = pairs.entry((cell.name.into(), cx.first_of(member))).or_default();
                // The files come one after the other, so a file that is there already is the last.
                if files.last() != Some(file) {
                    files.push(*file);
                }
            }
        }
    }
    (writers, pairs)
}

/// What the call may be resolved to, `None` where the fact leaves that open.
fn verdict(
    cx: Cx,
    file: FileId,
    scope: &Scope,
    invoke: &Invoke,
    [imported, module_writes]: [&Names; 2],
    (writers, pairs): (&Writers, &WrittenPairs),
) -> Res<Option<InvokeVerdict>> {
    let run = cx.run;
    let name = invoke.name;
    let declared = || invoke.declared.map(|span| InvokeVerdict::Spans(vec![span]));
    if invoke.rule == Rule::Unresolved {
        return Ok(Some(InvokeVerdict::Suppress));
    }
    let Some(member) = invoke.member else {
        if invoke.rule == Rule::Nearer {
            return Ok(declared());
        }
        let is_param = || scope.function.is_some_and(|function| function.of(run.model()).params.of(run.model()).iter().any(|param| param.name == name));
        let is_written = || scope.writes.iter().any(|cell| cell.member.is_none() && cell.name == name) || module_writes.contains(name);
        return Ok(Some(if is_param() || is_written() { InvokeVerdict::Suppress } else { declared().unwrap_or(InvokeVerdict::SameFile) }));
    };
    // `kit.Bench.label()` through an imported name is a path that the name tiers resolve.
    let head = run.texts.get(name).split_once('.').map_or("", |(head, _)| head);
    if !head.is_empty() && imported.get_text(&run.texts, head).is_some() {
        return Ok(None);
    }
    if invoke.rule == Rule::OfModule {
        return Ok(cx.is_held(pairs, file, name, member)?.then_some(InvokeVerdict::Suppress));
    }
    let Some(classes) = writers.get(&member) else { return Ok(None) };
    let Some(classes) = classes else { return Ok(Some(InvokeVerdict::Suppress)) };
    let receiver = if cx.is_receiver(name) { run.texts.keep("this") } else { name };
    let of = cx.callable_owner(FieldCall { file, symbol: scope.symbol, receiver, member })?;
    let elsewhere = of.filter(|of: &TypeRef| !classes.contains(&of.name));
    Ok(Some(elsewhere.map_or(InvokeVerdict::Suppress, |of| InvokeVerdict::Field { field: member, of })))
}
