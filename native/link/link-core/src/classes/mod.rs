//! The definition a name has in a file, the class a caller stands in, and the members a class has through its ancestors.

mod ancestors;
pub(crate) mod declaration;
mod names;
mod nesting;
mod twins;

use crate::shape::names_twin;
use crate::{Cx, Res, Site, SymbolDef};
use link_api::{PerFile, Run, Text};
use model::{FileId, FunctionInfo, FunctionInfoReturnedMembersKind, Id, Language};
pub(crate) use nesting::ClassNesting;
use std::cell::{OnceCell, RefCell};
pub(crate) use twins::plain_symbol;

/// A method that a class or an ancestor of it declares.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Hit {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
}

/// Which members of a class a call can reach.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum MemberSide {
    Instance,
    /// A member called on the class object itself.
    Class,
}

pub(crate) struct Cache {
    /// `memos.nestedClassNames`, in the order of their numbers.
    pub(crate) nested_class_names: OnceCell<crate::name_set::NameSet>,
    /// `memos.classNesting`, by the number of the file.
    pub(crate) nestings: PerFile<ClassNesting>,
    /// Where a name is put together to be looked up, so that no lookup makes a text of its own.
    joined: RefCell<String>,
}

impl Cache {
    pub(crate) fn new(run: &Run) -> Self {
        Cache { nested_class_names: OnceCell::new(), nestings: PerFile::new(run.files().len()), joined: RefCell::default() }
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// What the file defines under the name. A name by the key of a twin says which twin the call means, and a language may
    /// ignore the case of its callables: neither is ported.
    // port: src/core/symbol-linker.ts#symbolIn@b427b5fbcffb
    pub(crate) fn symbol_in(self, file: FileId, name: Text) -> Res<Option<&'r SymbolDef>> {
        let exact = self.tables.symbols.get(file, name);
        never!(exact.is_some() && names_twin(self.run.texts.get(name)), 27341);
        never!(exact.is_none() && self.callables_fold_case(self.run.language_of(file)), 27343);
        Ok(exact)
    }

    /// What the file defines under the name for who reads it as a member or imports it. A function that stands inside another
    /// one is neither. What stands for it is not ported.
    // port: src/core/symbol-linker.ts#memberSymbolIn@86abc14da728
    pub(crate) fn member_symbol_in(self, file: FileId, name: Text, _imported: bool) -> Res<Option<&'r SymbolDef>> {
        let Some(def) = self.symbol_in(file, name)? else { outside!(27262) };
        if let Some(scopes) = self.nested_scopes_of(file) {
            let model = self.run.model();
            let mut named = scopes.by_name.of(def.name).map(|at| &scopes.nodes[at as usize]);
            let inner = named.any(|node| {
                let function = node.function.of(model);
                function.line == def.line && (node.parent.is_some() || function.iife_local(model).is_some())
            });
            never!(inner, 27265);
        }
        Ok(Some(def))
    }

    /// Whether a factory hands back a function of its own as its member `name` (`return { kickoff: start }`). So far it is
    /// "none", or a stop.
    // port: src/core/symbol-linker.ts#factoryMemberDef@edd9c235b768
    pub(crate) fn factory_member_def(self, file: FileId, factory: Text, name: Text) -> Res<()> {
        let model = self.run.model();
        let Some(scopes) = self.nested_scopes_of(file) else { return Ok(()) };
        let mut holders = scopes.by_name.of(factory).filter(|at| scopes.nodes[*at as usize].parent.is_none());
        let (Some(holder), None) = (holders.next(), holders.next()) else { return Ok(()) };
        let holder = scopes.nodes[holder as usize].function;
        let returns = holder.of(model);
        let members = returns.returned_members(model).or(returns.returned_listed(model)).unwrap_or_default().of(model);
        let listed = members.iter().find(|member| member.key == name && member.kind == FunctionInfoReturnedMembersKind::Function);
        let local = listed.and_then(|member| member.local).map_or(name, Text::from);
        let of_holder = |at: &u32| scopes.nodes[*at as usize].parent.is_some_and(|parent| scopes.nodes[parent as usize].function == holder);
        never!(scopes.by_name.of(local).filter(of_holder).count() == 1, 27287);
        Ok(())
    }

    /// The definition that a member lookup found. That another class of the name has the member is not ported.
    // port: src/core/symbol-linker.ts#definitionOf@43e287553f63
    pub(crate) fn definition_of(self, hit: Hit) -> Res<Option<&'r SymbolDef>> {
        let def = self.symbol_in(hit.file, hit.symbol)?;
        never!(def.is_none_or(|def| def.line != hit.line), 27359);
        Ok(def)
    }

    /// The class in whose body the caller stands: the one its own name says, else the innermost around the call. In a function
    /// that extends a type it is that type, which is not ported. `Some(Text::EMPTY)` is an answer: the caller is known to
    /// stand in no class.
    // port: src/core/symbol-linker.ts#callerClass@dbb0e4b70bd3
    pub(crate) fn caller_class(self, site: Site<'m>) -> Res<Option<Text>> {
        let (model, line) = (self.run.model(), site.call.line);
        if !self.run.texts.get(site.symbol).starts_with("route:") {
            let class = self.owners_of(site.symbol).find(|class| self.tables.class_at.has(site.file, *class));
            if class.is_some() {
                return Ok(class);
            }
            let holding = |function: &&FunctionInfo| line >= function.line && line <= function.end_line;
            let function = self.functions_named(site.file, site.symbol).map(|id| id.of(model)).find(holding);
            never!(function.is_some_and(|function| function.params.of(model).iter().any(|param| param.is_receiver(model) == Some(true))), 8928);
        }
        let classes = self.run.analysis(site.file).classes.of(model);
        let innermost = crate::tables::classes_open_at(model, classes, line, false).first().map(|class| self.run.class_name(&classes[*class as usize]));
        Ok(Some(innermost.unwrap_or(Text::EMPTY)))
    }

    /// The class of the file that a definition is a method of.
    // port: src/core/symbol-linker.ts#memberClassOf@67e7185d8e2b
    pub(crate) fn member_class_of(self, file: FileId, def: &SymbolDef) -> Option<Text> {
        let model = self.run.model();
        let classes = self.owners_of(def.name).filter_map(|class| self.tables.class_at.get(file, class));
        let of_class = |class: &&model::ClassInfo| class.methods.of(model).iter().any(|method| method.line == def.line);
        classes.map(|class| class.of(model)).find(of_class).map(|class| self.run.class_name(class))
    }

    /// Whether a function bears the name of a class of its file. The one constructor that would tell them apart is not ported.
    // port: src/core/symbol-linker.ts#namesakeOfClass@88c9ea26cbd2
    pub(crate) fn namesake_of_class(self, file: FileId, function: Id<FunctionInfo>) -> Res<bool> {
        never!(self.tables.class_at.has(file, function.of(self.run.model()).name.into()), 6011);
        Ok(false)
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
    fn callables_fold_case(self, language: Language) -> bool {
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
