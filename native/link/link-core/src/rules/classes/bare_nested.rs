//! A type that a class nests and that the code below it writes by its last name alone (Swift `Header()`).

use crate::calls::{FitDef, NestedType};
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::plain_symbol;
use crate::markers::has_marker;
use crate::shape::{NameShape, CLASS_HEAD};
use crate::visible::project_of;
use crate::{Cx, Fit, Link, Res, Site, TypeRef};
use link_api::Text;
use model::{CallInfo, ClassInfo, Confidence, FileId, FunctionInfo, FunctionInfoVisibility, Id, Str, SymbolLinkStrategy};

/// A part of a type, and the constructor in it that a call runs.
#[derive(Clone, Copy)]
struct Built<'m> {
    file: FileId,
    part: Id<ClassInfo>,
    constructor: Option<&'m FunctionInfo>,
}

impl<'m> Cx<'_, 'm> {
    /// The type that the scope names by an alias of its own (`typealias Kit = Shirt`), or that the nearest class above it nests
    /// or names so: a class below writes it bare. None that another file keeps to itself. `Some(None)` is an alias that names
    /// no class of the project; `None` says that none of them has the name.
    // port: src/core/symbol-linker.ts#inheritedNestedType@5a2f6c034174
    pub(crate) fn inherited_nested_type(self, scope: Text, type_name: Text, file: FileId) -> Res<Option<Option<TypeRef>>> {
        let (run, model) = (self.run, self.run.model());
        for (depth, at) in self.scope_chain(scope, file)?.into_iter().enumerate() {
            let project = project_of(run, at.file);
            let path = [&*plain_symbol(run.texts.get(at.name)), "::", run.texts.get(type_name)].concat();
            let nested = run.texts.find(&path).filter(|name| depth > 0 && !self.tables.class_files.of(*name).is_empty());
            if let Some(name) = nested {
                if let Some(holder) = self.type_file_for(name, at.file, project, name)? {
                    let class = self.class_of(TypeRef { name, file: holder });
                    if holder == file || !class.is_some_and(|class| has_marker(run, class.of(model), "private")) {
                        return Ok(Some(Some(TypeRef { name, file: holder })));
                    }
                }
            }
            let mut aliased: Vec<Text> = Vec::new();
            for part in self.parts_at(at)?.iter() {
                aliased.extend(self.own_value(part.of(model).member_type_aliases(model), type_name).filter(|alias| !aliased.contains(alias)));
            }
            let Some(first) = aliased.first() else { continue };
            let path = run.texts.find(&run.texts.get(*first).replace('.', "::"));
            let names_class = |path: &Text| aliased.len() == 1 && *path != type_name && !self.tables.class_files.of(*path).is_empty();
            let Some(name) = path.filter(names_class) else { return Ok(Some(None)) };
            let holder = self.type_file_for(name, at.file, project, name)?;
            return Ok(Some(holder.map(|file| TypeRef { name, file })));
        }
        Ok(None)
    }

    /// The function of the class that declares another one in its body, by that one.
    fn holder_of(self, class: &ClassInfo, method: &FunctionInfo) -> Option<&'m FunctionInfo> {
        let lines = |of: &FunctionInfo| (of.line, of.end_line);
        let holds = |of: &&FunctionInfo| of.line <= method.line && method.end_line <= of.end_line && lines(of) != lines(method);
        class.methods.of(self.run.model()).iter().find(holds)
    }

    /// Whether the class body declares a function of the name, one of its own (`None`) or one that a function around the line
    /// declares in its body.
    // port: src/core/symbol-linker.ts#capitalFunctions@f4c49cff1a99
    fn declares_function(self, class: &ClassInfo, name: Text, held_at: Option<u32>) -> bool {
        let mut named = class.methods.of(self.run.model()).iter().filter(|method| Text::from(method.name) == name);
        named.any(|method| match (self.holder_of(class, method), held_at) {
            (Some(holder), Some(line)) => holder.line <= line && line <= holder.end_line,
            (holder, line) => holder.is_none() && line.is_none(),
        })
    }

    /// Whether a function of the name is nearer to the call than the type that the class at the scope has: one that the calling
    /// function declares in its body, or a method of a class between that of the caller and that one.
    // port: src/core/symbol-linker.ts#functionNearerThanType@ae5d31d2e8b8
    fn function_nearer_than_type(self, file: FileId, owner: Text, name: Text, line: u32, scope: Text) -> Res<bool> {
        let model = self.run.model();
        let mut at = owner;
        while at != Text::EMPTY {
            if self.class_parts_named(file).of(at).any(|part| self.declares_function(part.of(model), name, Some(line))) {
                return Ok(true);
            }
            if at == scope {
                return Ok(false);
            }
            for class in self.scope_chain(at, file)? {
                if self.parts_at(class)?.iter().any(|part| self.declares_function(part.of(model), name, None)) {
                    return Ok(true);
                }
            }
            at = self.scope_around(at, file, name);
        }
        Ok(false)
    }

    /// The first constructor of the part that accepts the call.
    fn fitting_in(self, part: &ClassInfo, names: &[Str], call: &CallInfo) -> Res<Option<&'m FunctionInfo>> {
        let model = self.run.model();
        let group: Vec<&FunctionInfo> = part.methods.of(model).iter().filter(|method| names.contains(&method.name)).collect();
        let def = |method: &&'m FunctionInfo| {
            let (line, params) = (method.line, method.params.of(model).iter().collect());
            FitDef { line, params, variadic: method.variadic(model) == Some(true), min: None, max: None }
        };
        let defs: Vec<FitDef> = group.iter().map(def).collect();
        let fits = self.overloads_fitting(&defs, &Fit::of_call(self.run, call), &[])?;
        Ok(fits.first().and_then(|first| group.iter().find(|method| method.line == group[*first].line)).copied())
    }

    /// The constructor that a call of the type runs, and the part of the type that declares it: one of the declaration that
    /// accepts the call, else one of an extension that the caller sees (`extension Club.Badge { init?(rank: Int) }`), else the
    /// first of the declaration. The declaration alone where the parts have none that the call can run.
    // port: src/core/symbol-linker.ts#constructorOfParts@e02b1bf4c001
    fn constructor_of_parts(self, from: FileId, class: Id<ClassInfo>, file: FileId, call: &CallInfo) -> Res<Built<'m>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(from));
        let of_class = class.of(model);
        let name = run.class_name(of_class);
        let names: &[Str] = run.facts_for(language).and_then(|facts| facts.constructor_names).unwrap_or_default().of(model);
        let own = Built { file, part: class, constructor: own_constructor(run, of_class, language, false) };
        if own.constructor.is_some() && self.fitting_in(of_class, names, call)?.is_some() {
            return Ok(own);
        }
        let parts = self.type_parts_of(class, file)?;
        if parts.len() > 1 {
            for at in self.tables.class_files.of(name) {
                if !self.part_visible(from, *at)? {
                    continue;
                }
                for part in self.class_parts_named(*at).of(name).filter(|part| part.of(model).extension.is_some() && parts.contains(part)) {
                    let fitting = self.fitting_in(part.of(model), names, call)?;
                    if fitting.is_some_and(|own| *at == from || own.visibility != Some(Some(FunctionInfoVisibility::Private))) {
                        return Ok(Built { file: *at, part, constructor: fitting });
                    }
                }
            }
        }
        Ok(own)
    }

    /// The type that is built by its last name alone (`Header()`, `Header.init()`) where a nested type is in scope so
    /// (`nestedTypesScopeBare`): one that the function around the call declares, else the one that the class of the caller, a
    /// class around it or a class above either nests, before any namesake at the top. None where the name is no such type, or
    /// where a parameter, a local, a type parameter of the caller or a function nearer than the type has it.
    // port: src/core/symbol-linker.ts#bareNestedConstruction@aa02b14821be
    pub(crate) fn bare_nested_construction(self, site: Site<'m>, shape: NameShape) -> Res<Option<Link>> {
        let (run, model, language, line) = (self.run, self.run.model(), self.run.language_of(site.file), site.line);
        if shape.parts > 2 || shape.is & CLASS_HEAD == 0 {
            return Ok(None);
        }
        if run.loaded_facts_for(language).and_then(|facts| facts.nested_types_scope_bare) != Some(true) {
            return Ok(None);
        }
        if shape.parts == 2 {
            let names: &[Str] = run.facts_for(language).and_then(|facts| facts.constructor_names).unwrap_or_default().of(model);
            if !shape.tail.is_some_and(|tail| names.iter().any(|name| Text::from(*name) == tail)) {
                return Ok(None);
            }
        }
        let name = run.texts.keep(run.texts.get(site.name).split('.').next().unwrap_or_default());
        // Most names are neither a local nor a nested type.
        let local = self.twins(site.file).function_local_class(run, name, line);
        let may_nest = self.nested_type_leaves()?.contains(name);
        if (local.is_none() && !may_nest) || self.shadowed_locally(site.file, site.symbol, name)? {
            return Ok(None);
        }
        let caller = self.enclosing_callable(site.file, site.symbol)?;
        let parameters = caller.and_then(|caller| caller.of(model).type_parameter_names(model)).unwrap_or_default();
        if parameters.of(model).iter().any(|parameter| Text::from(*parameter) == name) {
            return Ok(None);
        }
        if let Some(local) = local {
            return self.built_by_last_name(site, site.file, local, Confidence::Extracted);
        }
        let Some(owner) = self.caller_class(site)?.filter(|owner| *owner != Text::EMPTY) else { return Ok(None) };
        let Some(NestedType { class, scope }) = self.nested_type_ref(owner, name, site.file, false)? else { return Ok(None) };
        if self.function_nearer_than_type(site.file, owner, name, line, scope)? {
            return Ok(None);
        }
        let reached = self.twins(class.file).class_in_reach(run, class.name, class.file == site.file, line);
        reached.map_or(Ok(None), |reached| self.built_by_last_name(site, class.file, reached, Confidence::Inferred))
    }

    /// `class` is the place in the file.
    fn built_by_last_name(self, site: Site<'m>, file: FileId, class: u32, confidence: Confidence) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let Some(id) = run.analysis(file).classes.ids().nth(class as usize) else { return Ok(None) };
        let at = self.constructor_of_parts(site.file, id, file, site.call)?;
        let key = self.twins(at.file).class_key_in(run, at.part.of(model));
        let (symbol, line) = match at.constructor {
            Some(own) => (run.texts.keep(&[run.texts.get(key), ".", run.text(own.name)].concat()), own.line),
            None => (key, id.of(model).line),
        };
        self.make_link(site, (at.file, symbol, line), confidence, SymbolLinkStrategy::Constructor).map(Some)
    }
}
