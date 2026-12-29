//! The definition a name has in a file, the class a caller stands in, and the members a class has through its ancestors.

pub(crate) mod ancestors;
pub(crate) mod declaration;
mod names;
mod nesting;
mod twins;

use crate::calls::TwinKey;
use crate::catalogs::class_catalog::own_constructor;
use crate::imports::Defined;
use crate::shape::names_twin;
use crate::tables::{class_key, counts_name_classes, twins_known_by_owner, InFile, TypeRef};
use crate::{Cx, Res, Site, SymbolDef};
use link_api::{Cached, NumberMap, PerFile, Text};
use model::{ClassInfo, FileId, FunctionInfo, FunctionInfoReturnedMembersKind, Id, Language};
pub(crate) use nesting::ClassNesting;
use std::cell::{OnceCell, RefCell};
pub(crate) use twins::plain_symbol;

/// A definition by its place, which is what the TypeScript joins to a text to ask for it (`methodKey`): a method that a class or
/// an ancestor of it declares, and either end of a link. A member of a class has the symbol `Class.member`.
// port: src/core/symbol-linker.ts#methodKey@c7eee865447a
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Hit {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
}

impl Hit {
    /// The definition of the file, on its own line.
    pub(crate) fn of(file: FileId, def: &SymbolDef) -> Self {
        Hit { file, symbol: def.name, line: def.line }
    }
}

impl From<Defined> for Hit {
    fn from(defined: Defined) -> Self {
        Hit::of(defined.file, &defined.def)
    }
}

/// For a target that is put together where it is linked to.
impl From<(FileId, Text, u32)> for Hit {
    fn from((file, symbol, line): (FileId, Text, u32)) -> Self {
        Hit { file, symbol, line }
    }
}

/// Which members of a class a call can reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MemberSide {
    Instance,
    /// A member called on the class object itself.
    Class,
}

#[derive(Default)]
pub(crate) struct Cache {
    /// `memos.nestedClassNames`, in the order of their numbers.
    pub(crate) nested_class_names: OnceCell<crate::name_set::NameSet>,
    /// `memos.classNesting`, by the number of the file.
    pub(crate) nestings: PerFile<ClassNesting>,
    /// `foldedSymbols`: the numbers of the definitions by their names in small letters, in the files whose language ignores case.
    folded_symbols: OnceCell<NumberMap<(FileId, Text), u32>>,
    /// Where a name is put together to be looked up, so that no lookup makes a text of its own.
    joined: RefCell<String>,
    /// The names of members by class and member. One that the run has not as a text can come later, so it is not kept.
    member_names: Cached<(Text, Text), Text>,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// What the file defines under the name, whatever its case where the language ignores that of its callables. A name by the
    /// key of a twin says that the call means that one.
    // port: src/core/symbol-linker.ts#symbolIn@b427b5fbcffb
    pub(crate) fn symbol_in(self, file: FileId, name: Text) -> Option<&'r SymbolDef> {
        let exact = self.tables.symbols.get(file, name);
        match exact {
            Some(def) if names_twin(self.run.texts.get(name)) => self.settle_twin(file, def.line),
            None if self.callables_fold_case(self.run.language_of(file)) => return self.folded_symbol(file, self.run.texts.get(name)),
            _ => {}
        }
        exact
    }

    /// [`symbol_in`](Self::symbol_in) for a member of the class, whose name is put together for the question.
    pub(crate) fn member_symbol(self, class: TypeRef, member: Text) -> Option<&'r SymbolDef> {
        match self.member_name(class.name, member) {
            Some(name) => self.symbol_in(class.file, name),
            None if self.callables_fold_case(self.run.language_of(class.file)) => {
                let texts = &self.run.texts;
                self.folded_symbol(class.file, &[texts.get(class.name), ".", texts.get(member)].concat())
            }
            None => None,
        }
    }

    /// The first definition of the file whose name differs in case only. The keys of twins and the paths are not among them.
    fn folded_symbol(self, file: FileId, name: &str) -> Option<&'r SymbolDef> {
        let (run, symbols) = (self.run, &self.tables.symbols);
        let folded = self.caches.classes.folded_symbols.get_or_init(|| {
            let mut folded = NumberMap::default();
            for ((file, name), made) in symbols.definitions.own.rows() {
                if self.callables_fold_case(run.language_of(*file)) {
                    folded.entry((*file, run.texts.keep(&run.texts.get(*name).to_lowercase()))).or_insert(*made);
                }
            }
            folded
        });
        let made = folded.get(&(file, run.texts.find(&name.to_lowercase())?))?;
        Some(&symbols.made[*made as usize].0)
    }

    /// Notes that the call which is resolved reaches the twin on the line of the file: the members of the other one are no
    /// overloads of its target.
    // port: src/core/symbol-linker.ts#settleTwin@b9fa2a66b231
    pub(crate) fn settle_twin(self, file: FileId, line: u32) {
        let (run, calls) = (self.run, &self.caches.calls);
        let Some(call) = calls.call_at.get() else { return };
        let language = run.language_of(file);
        if twins_known_by_owner(run, language) || counts_name_classes(run, language) {
            calls.settled_twins.borrow_mut().insert(TwinKey { call: (call.file, call.line), class: (file, line) }, ());
        }
    }

    /// The function that a factory hands back as its member `name`: the one inside it of that name, or the one that a key of
    /// its returned object names (`return { kickoff: start }`). `None` where it holds none or several.
    // port: src/core/symbol-linker.ts#factoryMemberDef@edd9c235b768
    pub(crate) fn factory_member_def(self, file: FileId, factory: Text, name: Text) -> Res<Option<&'r SymbolDef>> {
        let model = self.run.model();
        let Some(scopes) = self.nested_scopes_of(file) else { return Ok(None) };
        let mut holders = scopes.by_name.of(factory).filter(|at| scopes.nodes[*at as usize].parent.is_none());
        let (Some(holder), None) = (holders.next(), holders.next()) else { return Ok(None) };
        let holder = scopes.nodes[holder as usize].function;
        let returns = holder.of(model);
        let members = returns.returned_members(model).or(returns.returned_listed(model)).unwrap_or_default().of(model);
        let listed = members.iter().find(|member| member.key == name && member.kind == FunctionInfoReturnedMembersKind::Function);
        let local = listed.and_then(|member| member.local).map_or(name, Text::from);
        let of_holder = |node: &&crate::scopes::ScopeNode| node.parent.is_some_and(|parent| scopes.nodes[parent as usize].function == holder);
        let mut nested = scopes.by_name.of(local).map(|at| &scopes.nodes[at as usize]).filter(of_holder);
        let (Some(only), None) = (nested.next(), nested.next()) else { return Ok(None) };
        self.definition_of_function(file, only.function).map(Some)
    }

    /// The definition that a member lookup found. Of two classes of a name it is that of the one that stands around the line.
    // port: src/core/symbol-linker.ts#definitionOf@43e287553f63
    pub(crate) fn definition_of(self, hit: Hit) -> Option<&'r SymbolDef> {
        let def = self.symbol_in(hit.file, hit.symbol);
        let on_line = |def: &&SymbolDef| def.line == hit.line;
        if def.as_ref().is_some_and(on_line) {
            return def;
        }
        let (run, twins) = (self.run, self.twins(hit.file));
        let written = run.texts.get(hit.symbol);
        let owner = written.rfind('.').filter(|dot| *dot > 0).and_then(|dot| Some((run.texts.find(&written[..dot])?, &written[dot..])));
        let own = owner.and_then(|(owner, member)| Some((twins.held_twin_at(run, owner, hit.line)?, member)));
        let Some((own, member)) = own else { return def };
        let key = class_key(run, &run.analysis(hit.file).classes.of(run.model())[own as usize]);
        let member = self.symbol_in(hit.file, run.texts.keep(&[run.texts.get(key), member].concat()));
        member.filter(on_line).or(def)
    }

    /// The class in whose body the caller stands: the one its own name says, else the innermost around the call. In a function
    /// that extends a type it is that type, and `None` where the file does not declare it: the file cannot judge its members.
    /// `Some(Text::EMPTY)` is an answer too: the caller is known to stand in no class.
    // port: src/core/symbol-linker.ts#callerClass@dbb0e4b70bd3
    pub(crate) fn caller_class_at(self, file: FileId, symbol: Text, line: u32) -> Option<Text> {
        let model = self.run.model();
        if !self.run.texts.get(symbol).starts_with("route:") {
            let class = self.owners_of(symbol).find(|class| self.tables.class_at.has(file, *class));
            if class.is_some() {
                return class;
            }
            let holding = |function: &&FunctionInfo| line >= function.line && line <= function.end_line;
            let function = self.functions_named(file, symbol).map(|id| id.of(model)).find(holding);
            if let Some(receiver) = function.and_then(|function| function.params.of(model).iter().find(|param| param.is_receiver(model) == Some(true))) {
                let written = receiver.r#type.map(|written| self.run.text(written));
                let extended = self.receiver_type_name(written, self.run.language_of(file), false);
                return extended.filter(|class| self.tables.class_at.has(file, *class));
            }
        }
        Some(self.open_classes(file, line).next().map_or(Text::EMPTY, |innermost| self.run.class_name(innermost)))
    }

    pub(crate) fn caller_class(self, site: Site<'m>) -> Option<Text> {
        self.caller_class_at(site.file, site.symbol, site.line)
    }

    /// The record of that class, whose fields the caller sees.
    pub(crate) fn class_around_caller(self, site: Site<'m>) -> Option<InFile<ClassInfo>> {
        let class = self.caller_class(site).and_then(|name| self.class_of(TypeRef { name, file: site.file }));
        class.map(|class| (site.file, class))
    }

    /// The class of the file that a definition is a method of.
    // port: src/core/symbol-linker.ts#memberClassOf@67e7185d8e2b
    pub(crate) fn member_class_of(self, file: FileId, def: &SymbolDef) -> Option<Text> {
        let model = self.run.model();
        let classes = self.owners_of(def.name).filter_map(|class| self.tables.class_at.get(file, class));
        let of_class = |class: &&model::ClassInfo| class.methods.of(model).iter().any(|method| method.line == def.line);
        classes.map(|class| class.of(model)).find(of_class).map(|class| self.run.class_name(class))
    }

    /// Whether the function is a declaration of its own beside a class of its name in the file: a call of it builds nothing. A
    /// function that is the class (`function Club()` with a prototype) begins where the class or its constructor does.
    // port: src/core/symbol-linker.ts#namesakeOfClass@88c9ea26cbd2
    pub(crate) fn namesake_of_class(self, file: FileId, function: Id<FunctionInfo>) -> bool {
        let (run, model) = (self.run, self.run.model());
        let function = function.of(model);
        let Some(class) = self.tables.class_at.get(file, function.name.into()) else { return false };
        let class = class.of(model);
        let own = own_constructor(run, class, run.language_of(file), true).filter(|own| own.line == function.line);
        if class.line != function.line {
            return own.is_none();
        }
        // Both on one line (a minified file): their columns say so.
        let columns = own.and_then(|own| own.column(model)).zip(function.column(model));
        columns.is_some_and(|(own, function)| own != function)
    }

    /// Whether the file defines the name as a function or a class.
    // port: src/core/symbol-linker.ts#callableAt@e6d240ea1f59
    pub(crate) fn callable_at(self, file: FileId, name: Text) -> bool {
        self.tables.class_at.has(file, name) || self.functions_named(file, name).len() > 0
    }

    // port: src/core/symbol-linker.ts#caseInsensitive@587eca28cae9
    pub(crate) fn case_insensitive(self, language: Language) -> bool {
        self.run.states(language, |stated| stated.case_insensitive_names)
    }

    // port: src/core/symbol-linker.ts#callablesFoldCase@b7c662d2cb0c
    pub(crate) fn callables_fold_case(self, language: Language) -> bool {
        self.case_insensitive(language) || self.run.states(language, |stated| stated.case_insensitive_callables)
    }

    /// The name as the language compares it: in small letters where case says nothing.
    // port: src/core/symbol-linker.ts#nameKey@64a181022244
    pub(crate) fn name_key(self, language: Language, name: Text) -> Text {
        if self.case_insensitive(language) {
            self.run.texts.keep(&self.run.texts.get(name).to_lowercase())
        } else {
            name
        }
    }

    /// The same for the name of what is called.
    pub(crate) fn callable_key(self, language: Language, name: Text) -> Text {
        if self.callables_fold_case(language) {
            self.run.texts.keep(&self.run.texts.get(name).to_lowercase())
        } else {
            name
        }
    }

    /// The text of that key, for a name that is put together and that the run may not have.
    pub(crate) fn folded_callable(self, language: Language, name: String) -> String {
        if self.callables_fold_case(language) {
            name.to_lowercase()
        } else {
            name
        }
    }

    /// `nameKey(language, a) === nameKey(language, b)`. Two names of ASCII are compared without their lowercase texts.
    // port: src/core/symbol-linker.ts#nameKey@64a181022244
    pub(crate) fn same_name(self, language: Language, a: Text, b: Text) -> bool {
        let [first, second] = [a, b].map(|name| self.run.texts.get(name));
        let alike = || if first.is_ascii() && second.is_ascii() { first.eq_ignore_ascii_case(second) } else { first.to_lowercase() == second.to_lowercase() };
        a == b || (self.case_insensitive(language) && alike())
    }
}

#[cfg(test)]
mod tests;
