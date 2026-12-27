//! The type that a value is declared with, as it is written: the project may have no class of the name.

use super::MAX_STATED_PATH;
use crate::calls::{DeclaredType, Taken, Written};
use crate::languages::{package_scoped, types_span_files};
use crate::members::SELF_HEADS;
use crate::type_files::bases::MAX_BASE_DEPTH;
use crate::{Cx, Place, Res, Segment, SymbolDef, TypeRef};
use js_regex::js_regex;
use link_api::{ElementUse, Text};
use link_shared::dir_with_slash;
use model::{said, says, trim, FileId, FunctionInfoLocalTypes, Language, Str};

/// The names of the steps with the separator between them.
pub(super) fn joined(cx: Cx, steps: &[Segment], separator: &str) -> String {
    let names: Vec<&str> = steps.iter().map(|step| cx.run.texts.get(step.name)).collect();
    names.join(separator)
}

pub(super) fn is_self_head(cx: Cx, name: Text) -> bool {
    SELF_HEADS.contains(&cx.run.texts.get(name))
}

fn of_value(written: Written) -> DeclaredType {
    DeclaredType { written: written.text, file: written.file, type_parameters: None, by: None }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The type that the definition writes for what it gives.
    pub(super) fn written_result(self, def: SymbolDef) -> Option<Text> {
        let rest = self.rest_of(def);
        rest.declared_return.or_else(|| rest.return_type.flatten())
    }

    /// The written type of what the definition gives, with the type parameters of the function: the call binds them.
    // port: src/core/symbol-linker.ts#declaredResult@32a184d9551d
    fn declared_result(self, def: SymbolDef, written: Text, file: FileId) -> DeclaredType {
        let type_parameters = self.rest_of(def).type_parameter_names.iter().copied().collect();
        DeclaredType { written, file, type_parameters: Some(type_parameters), by: Some(def) }
    }

    /// The type that the method of the class, its own or one of a base, writes for what it gives.
    // port: src/core/symbol-linker.ts#methodDeclaredReturn@aaf047ffc86a
    pub(super) fn method_declared_return(self, class: TypeRef, method: Text) -> Res<Option<DeclaredType>> {
        let Some(hit) = self.called_member(class, method, false)? else { return Ok(None) };
        let def = self.called_def(hit, method)?;
        Ok(def.and_then(|def| Some(self.declared_result(def, self.written_result(def)?, hit.file))))
    }

    /// The local of the caller with a type of its own that is a path (`ports.repo`): a member of an inline object type.
    // port: src/core/symbol-linker.ts#statedMemberLocal@14a3f7bc51d9
    pub(super) fn stated_member_local(self, file: FileId, symbol: Text, path: &str) -> Res<bool> {
        let Some(path) = self.run.texts.find(path) else { return Ok(false) };
        Ok(self.locals_of_caller(file, symbol)?.any(|local| local.name == path && says(local.r#type)))
    }

    /// The locals that the caller of this name declares.
    pub(super) fn locals_of_caller(self, file: FileId, symbol: Text) -> Res<impl Iterator<Item = &'m FunctionInfoLocalTypes> + use<'r, 'm>> {
        let caller = self.enclosing_callable(file, symbol)?;
        Ok(caller.into_iter().flat_map(move |caller| self.locals_in_sight(symbol, caller)))
    }

    /// The type that the last step is declared with: what a method returns, or what a field is. The steps before it are typed
    /// as those of any receiver.
    // port: src/core/symbol-linker.ts#chainDeclaredType@7c91b5db2c7c
    pub(crate) fn chain_declared_type(self, place: Place, chain: &[Segment], depth: u32) -> Res<Option<DeclaredType>> {
        let Place { file, symbol, consumer } = place;
        let (run, language) = (self.run, self.run.language_of(file));
        let Some((last, before)) = chain.split_last() else { return Ok(None) };
        let own_class = self.own_class(file, consumer).then_some(TypeRef { name: consumer, file });
        let owner = match before {
            [] if last.call => return self.call_declared_type(place, own_class, last.name),
            // A bare name is a field only where a field needs no `this.` before it.
            [] if run.states(language, |facts| facts.explicit_self_members) => return Ok(None),
            [] => {
                let field = match own_class {
                    Some(class) => self.field_declared_type((class.name, Some(class.file)), last.name, true)?,
                    None => None,
                };
                let written = match field {
                    Some(field) => Some(field),
                    None => self.module_variable_type(file, last.name)?,
                };
                return Ok(written.map(of_value));
            }
            [head] if !head.call && is_self_head(self, head.name) => match own_class {
                Some(class) => Some(class),
                // In an extension function `this` is what it extends.
                None if consumer == Text::EMPTY => {
                    let point = self.receiver_point(file, self.enclosing_callable(file, symbol)?)?;
                    point.and_then(|point| Some(TypeRef { name: point.type_name, file: point.type_file? }))
                }
                None => None,
            },
            _ => {
                if before.len() <= MAX_STATED_PATH && !chain.iter().any(|step| step.call) {
                    let path = joined(self, chain, ".");
                    if self.stated_member_local(file, symbol, &path)? {
                        let stated = self.locals_of_caller(file, symbol)?.find(|local| run.text(local.name) == path);
                        return Ok(stated.map(|local| of_value(Written { text: local.r#type.into(), file })));
                    }
                }
                let point = self.chain_point(place, before, depth + 1, false, None, None)?;
                let owner = point.and_then(|point| Some(TypeRef { name: point.type_name, file: point.type_file? }));
                if owner.is_none() && last.call && before.len() == 1 && !before[0].call && types_span_files(run, language) {
                    return self.package_function_type(place, before[0].name, last.name);
                }
                owner
            }
        };
        let Some(owner) = owner else {
            // A property of a value that is of a library's class itself.
            if last.call || depth as usize >= MAX_BASE_DEPTH || !self.has_library_properties(file) {
                return Ok(None);
            }
            let Some(library) = self.library_receiver_type_of(place, before, None)? else { return Ok(None) };
            return Ok(self.library_property_of(file, library, last.name)?.and_then(Text::said).map(|text| of_value(Written { text, file })));
        };
        if last.call {
            return self.method_declared_return(owner, last.name);
        }
        if let Some(field) = self.field_declared_type((owner.name, Some(owner.file)), last.name, true)? {
            return Ok(Some(of_value(field)));
        }
        match self.bean_getter_hit(Some(language), owner, last.name)? {
            Some(getter) => self.method_declared_return(owner, getter),
            None => Ok(None),
        }
    }

    /// [`chain_declared_type`](Self::chain_declared_type) of a call that has no receiver: of the caller's own method, or of a
    /// function of its file, of an import or of its package.
    fn call_declared_type(self, place: Place, own_class: Option<TypeRef>, name: Text) -> Res<Option<DeclaredType>> {
        let Place { file, symbol, .. } = place;
        if let Some(class) = own_class {
            if let Some(own) = self.method_declared_return(class, name)? {
                return Ok(Some(own));
            }
        }
        let linked = self.linked_head_def(file, symbol, name)?;
        if let Some(def) = self.or_in_file(linked, file, name)? {
            if let Some(written) = self.written_result(def) {
                return Ok(Some(self.declared_result(def, written, file)));
            }
        }
        let link = match self.imported_function_link(file, symbol, name)? {
            Some(link) => Some(link),
            None => self.package_function_link(file, symbol, name)?,
        };
        let Some(link) = link else { return Ok(None) };
        let def = self.linked_def(&link)?;
        Ok(def.and_then(|def| Some(self.declared_result(def, self.written_result(def)?, link.target_file))))
    }

    /// The type of what a function of an imported package gives (`squad.Roster()`), as the file of that package writes it.
    fn package_function_type(self, place: Place, package: Text, name: Text) -> Res<Option<DeclaredType>> {
        let texts = &self.run.texts;
        let whole = texts.keep(&[texts.get(package), ".", texts.get(name)].concat());
        let Some(link) = self.qualified_function_link(place.file, place.symbol, whole)? else { return Ok(None) };
        let def = self.linked_def(&link)?.filter(|def| def.name == name);
        Ok(def.and_then(|def| Some(self.declared_result(def, self.written_result(def)?, link.target_file))))
    }

    /// The type of a variable that the file declares outside of every function, or that an import puts in scope, or that a file
    /// beside it declares where a package is a directory. Two that differ decide nothing.
    // port: src/core/symbol-linker.ts#moduleVariableType@c0fe81794ef3
    pub(crate) fn module_variable_type(self, file: FileId, name: Text) -> Res<Option<Written>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let key = self.name_key(language, name);
        let bound_in = |file: FileId| {
            let bindings = run.analysis(file).module_bindings(model).unwrap_or_default().of(model);
            bindings.iter().find(|binding| self.name_key(language, binding.name.into()) == key)
        };
        let written = |text: Str, file| said(text).map(Text::from).map(|text| Written { text, file });
        if let Some(own) = bound_in(file) {
            return Ok(written(own.r#type, file));
        }
        let scoped = self.in_scope_module_bindings(file, name)?;
        if let Some(first) = scoped.first() {
            let type_of = |one: &crate::calls::InScopeBinding| one.binding.of(model).r#type;
            let agree = scoped.iter().all(|one| type_of(one) == type_of(first));
            return Ok(written(type_of(first), first.holder).filter(|_| agree));
        }
        if !types_span_files(run, language) {
            return Ok(None);
        }
        let mut found: Option<Written> = None;
        for beside in self.binding_files_in(language, dir_with_slash(run.path(file))) {
            let Some(one) = bound_in(*beside).filter(|_| *beside != file).and_then(|binding| written(binding.r#type, *beside)) else { continue };
            if found.is_some_and(|found| found.text != one.text) {
                return Ok(None);
            }
            found = Some(one);
        }
        Ok(found)
    }

    /// The type of an element of a value with the declared type, and the file that writes it: as the language writes a
    /// collection, else as the collection that the name is declared as. `taken` says how the element is taken out.
    // port: src/core/symbol-linker.ts#declaredElementIn@49c61991948b
    pub(crate) fn declared_element_in(self, language: Language, declared: Text, file: FileId, taken: Option<Taken>) -> Res<Option<Written>> {
        let run = self.run;
        let Some(element_of) = run.ask(language).collection_element_of()? else { return Ok(None) };
        let as_taken = taken.map(|taken| match taken {
            Taken::Iterated => ElementUse::Iterated,
            Taken::Dereferenced => ElementUse::Dereferenced,
            Taken::Received => ElementUse::Received,
        });
        let element = |written: &str, file| {
            let element = element_of(written, as_taken).filter(|element| !element.is_empty());
            element.map(|element| Written { text: run.texts.keep(&element), file })
        };
        let written = trim(run.texts.get(declared));
        if let Some(own) = element(written, file) {
            return Ok(Some(own));
        }
        if matches!(taken, Some(Taken::Iterated | Taken::Dereferenced)) {
            return Ok(None);
        }
        let collection = self.collection_declaration(language, written, file)?;
        Ok(collection.and_then(|collection| element(run.texts.get(collection.text), collection.file)))
    }

    /// The collection that a named type is declared as, and the file that declares it: that of its package where a package is a
    /// directory, else the one that an alias of the name would lead to.
    // port: src/core/symbol-linker.ts#collectionDeclaration@03c077e001b3
    fn collection_declaration(self, language: Language, declared: &str, file: FileId) -> Res<Option<Written>> {
        let run = self.run;
        let Some(index) = &self.tables.collection_types else { return Ok(None) };
        let name = declared.strip_prefix('*').unwrap_or(declared);
        if package_scoped(run, language) {
            return Ok(self.declared_in_package(index, name, file)?.map(|def| Written { text: def.target, file: def.file }));
        }
        if !js_regex!(r"^[A-Za-z_]\w*$").test(name) {
            return Ok(None);
        }
        let Some(name) = run.texts.find(name) else { return Ok(None) };
        let text = self.follow_type_alias(Some(index), name, file, |_, _| Ok(false), None)?;
        Ok((text != name).then_some(Written { text, file }))
    }
}
