//! What a bare name is in the function that reads it: a local, a parameter, a field, a name of the module.
use super::memo::{ScopedName, ScopedNameKey};
use crate::basics::limits::MAX_INITIALIZER_DEPTH;
use crate::calls::{Receiver, Written};
use crate::classes::declaration::is_constructor;
use crate::shape::SETUP;
use crate::tables::TwinSide;
use crate::visible::project_of;
use crate::{Cx, Initializer, Place, Point, Res, Told, TypeRef};
use link_api::{ElementUse, Text};
use link_shared::receiver_type_candidates;
use model::{said, FileId, FunctionInfo, FunctionInfoLocalTypes, Id, Num, ParamInfo};
use std::rc::Rc;

/// As many functions are gone outwards at most for a local of one that holds the reader.
const MAX_OUTER_FUNCTIONS: u32 = 4;

/// The function that reads the name, and the locals of the name that it sees.
struct Reader<'l, 'm> {
    place: Place,
    name: Text,
    /// The name as the language folds it.
    key: Text,
    callable: Option<Id<FunctionInfo>>,
    bindings: &'l [&'m FunctionInfoLocalTypes],
    depth: u32,
}

/// What declares the name with a type.
#[derive(Clone, Copy)]
struct Declared<'m> {
    /// As it is written; empty where nothing is.
    written: Text,
    qualifier: Option<Text>,
    /// The line of a local.
    line: Option<u32>,
    param: Option<&'m ParamInfo>,
}

impl<'m> Cx<'_, 'm> {
    /// What the name is in the function. `branches` takes the types that the branches give it, where they differ.
    // port: src/core/symbol-linker.ts#scopedName@feaa85d1708d
    pub(crate) fn scoped_name(self, place: Place, name: Text, depth: u32, branches: Option<&mut Vec<Point>>) -> Res<Option<Point>> {
        let (calls, model) = (&self.caches.calls, self.run.model());
        let mut key =
            ScopedNameKey { place, name, depth, branches: branches.is_some(), is_tail_head: calls.tail_head.get() == Some(name), line: None, holder: None };
        // An overload and a local that states its block make a name another value from line to line, and so does what a function
        // imports or declares for itself. Of several functions of the caller's name the one that holds the call types it.
        if let Some(at) = calls.call_at.get() {
            let of_symbol = at.symbol == place.symbol;
            let caller = self.enclosing_callable(place.file, place.symbol)?;
            let per_line = (of_symbol && self.method_overloads(place.file)?.of(place.symbol).len() > 0)
                || caller.is_some_and(|caller| self.has_block_locals(caller))
                || self.scoped_imports_of(place.file)
                || self.twins(place.file).holds_function_twins(self.run);
            key.line = per_line.then_some(at.line);
            let several = of_symbol && self.functions_named(place.file, place.symbol).len() > 1;
            let caller = caller.filter(|_| several).map(|caller| caller.of(model));
            key.holder = caller.map(|caller| (caller.line, caller.column(model).map(Num::get)));
        }
        let anew = || -> Res<ScopedName> {
            let mut pushed = Vec::new();
            let point = self.scoped_name_anew(place, name, depth, branches.is_some().then_some(&mut pushed))?;
            Ok(ScopedName { point, branches: (!pushed.is_empty()).then(|| Rc::from(pushed)) })
        };
        let answer = self.caches.rules.names.scoped_names.get_or_try(key, anew)?;
        if let (Some(branches), Some(pushed)) = (branches, answer.branches) {
            branches.extend_from_slice(&pushed);
        }
        Ok(answer.point)
    }

    // port: src/core/symbol-linker.ts#scopedNameUncached@4bda97bccedb
    fn scoped_name_anew(self, place: Place, name: Text, depth: u32, mut branches: Option<&mut Vec<Point>>) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(place.file);
        let callable = self.enclosing_callable(place.file, place.symbol)?;
        let key = self.name_key(language, name);
        // The first name of a call on a member of the caller itself is that member and nothing that the function binds.
        let is_member = depth == 0 && self.caches.calls.tail_head.get() == Some(name);
        let bindings: Vec<&FunctionInfoLocalTypes> = match callable {
            Some(callable) if !is_member => {
                self.locals_in_sight(place.symbol, callable).filter(|local| self.name_key(language, local.name.into()) == key).collect()
            }
            _ => Vec::new(),
        };
        let reader = Reader { place, name, key, callable, bindings: &bindings, depth };
        let mut local = bindings.first().copied();
        if let Some(first) = local.filter(|first| states_nothing(first, model)) {
            if let Some(alias) = first.alias_of(model) {
                return self.behind_alias(&reader, alias.into(), branches);
            }
            if let Some(collection) = first.element_of_type(model) {
                return self.element_of_declared(&reader, collection.into(), first.received(model).is_some());
            }
        }
        if !self.agrees_with_inferred(&reader)? {
            return Ok(None);
        }
        // `auto kit = read<Kit>(buffer)`: what the call gives. Where that says nothing the local is of the type as it is written.
        if let Some(first) = local.filter(|first| first.qualifier(model).and_then(said).is_none() && bindings.len() == 1) {
            if let Some(called) = first.called_as(model).and_then(said) {
                if self.called_template_local(place.file, place.symbol, first)? {
                    if let Some(given) = self.given_by_template(place, called.into(), depth)? {
                        return Ok(Some(given));
                    }
                }
            }
        }
        let of_key = |param: &&ParamInfo| self.name_key(language, param.name.into()) == key;
        let param = || callable.and_then(|callable| callable.of(model).params.of(model).iter().find(of_key));
        if local.is_some_and(|local| local.from.and_then(said).is_some() && said(local.r#type).is_none() && local.qualifier(model).and_then(said).is_none()) {
            if let Some(typed) = self.agreed_initializer(&reader, branches.as_deref_mut())? {
                return Ok(Some(typed));
            }
            // A local that takes the place of a parameter keeps the declared type of that one, where the call states none.
            local = None;
            if param().is_none() {
                return Ok(None);
            }
        }
        if let Some(local) = local.filter(|local| local.qualifier(model).and_then(said).is_none()) {
            if let Some(written) = said(local.r#type) {
                match self.member_construction_point(place, written.into(), depth)? {
                    Told::Is(made) => return Ok(Some(Point { member: name, ..made })),
                    Told::Nothing => return Ok(None),
                    Told::Unsaid => {}
                }
            }
        }
        let declared = match local {
            Some(local) => Some(Declared {
                written: local.r#type.into(),
                qualifier: local.qualifier(model).and_then(said).map(Text::from),
                line: local.line.map(Num::get),
                param: None,
            }),
            None if is_member => None,
            None => param().map(|param| Declared {
                written: param.r#type.map_or(Text::EMPTY, Text::from),
                qualifier: param.qualifier(model).and_then(said).map(Text::from),
                line: None,
                param: Some(param),
            }),
        };
        if let Some(declared) = declared {
            let path = local.map_or_else(|| declared.param.and_then(|param| param.type_path(model)), |local| local.type_path(model));
            return self.declared_name(&reader, declared, path.and_then(said).map(Text::from), branches);
        }
        self.name_around(&reader, branches)
    }

    /// `const cup = trophy`: what the other name is, where each binding takes the value of that one.
    fn behind_alias(self, reader: &Reader<'_, 'm>, alias: Text, branches: Option<&mut Vec<Point>>) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let same = |local: &&FunctionInfoLocalTypes| states_nothing(local, model) && local.alias_of(model).map(Text::from) == Some(alias);
        let of_itself = self.name_key(run.language_of(reader.place.file), alias) == reader.key;
        if !reader.bindings.iter().all(same) || reader.depth >= MAX_INITIALIZER_DEPTH || of_itself {
            return Ok(None);
        }
        let aliased = self.scoped_name(reader.place, alias, reader.depth + 1, branches)?;
        Ok(aliased.map(|aliased| Point { member: reader.name, ..aliased }))
    }

    /// `for _, club := range clubs` over a value of a declared collection type: the element that the declaration holds.
    fn element_of_declared(self, reader: &Reader<'_, 'm>, collection: Text, received: bool) -> Res<Option<Point>> {
        let model = self.run.model();
        let same = |local: &&FunctionInfoLocalTypes| {
            let holds = local.element_of_type(model).map(Text::from) == Some(collection);
            states_nothing(local, model) && holds && local.received(model).is_some() == received
        };
        if !reader.bindings.iter().all(same) {
            return Ok(None);
        }
        let file = reader.place.file;
        let element = self.declared_element_in(self.run.language_of(file), collection, file, received.then_some(ElementUse::Received))?;
        match element {
            Some(Written { text, file }) => self.returned_point(Some(text), file, Receiver::none(reader.place.consumer), false, None),
            None => Ok(None),
        }
    }

    /// A type that is read off one assignment holds only while every other one, which a call makes, gives the same type.
    fn agrees_with_inferred(self, reader: &Reader<'_, 'm>) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(reader.place.file);
        let inferred = reader.bindings.iter().filter(|local| local.inferred(model).is_some()).find_map(|local| said(local.r#type));
        let Some(inferred) = inferred else { return Ok(true) };
        let own = self.receiver_type_name(Some(run.text(inferred)), language, false).map(|own| self.name_key(language, own));
        for made in reader.bindings.iter().filter(|local| local.from.and_then(said).is_some() && said(local.r#type).is_none()) {
            let point = self.initializer_point(reader.place, &Initializer::of_local(run, made), reader.depth)?;
            if own.is_none() || point.map(|point| self.name_key(language, point.type_name)) != own {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// What the function that is called with type arguments declares to return, or else what the call gives as any other does.
    fn given_by_template(self, place: Place, called: Text, depth: u32) -> Res<Option<Point>> {
        if let Some(function) = self.called_template_function(place.file, place.symbol, called)? {
            let result = self.declared_result_point(function.file, Some(function.def), Receiver::none(place.consumer), false)?;
            if result.is_some() {
                return Ok(result);
            }
        }
        self.initializer_point(place, &Initializer { from: Some(called), ..Initializer::default() }, depth)
    }

    /// The type that every call gives which makes the local, one for each branch. Where they differ `branches` takes each one.
    fn agreed_initializer(self, reader: &Reader<'_, 'm>, branches: Option<&mut Vec<Point>>) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let made: Vec<&FunctionInfoLocalTypes> = reader.bindings.iter().filter(|local| local.from.and_then(said).is_some()).copied().collect();
        let mut typed = None;
        let mut each: Vec<Point> = Vec::new();
        for local in &made {
            let Some(point) = self.initializer_point(reader.place, &Initializer::of_local(run, local), reader.depth)? else { return Ok(None) };
            if !each.iter().any(|known| (known.type_file, known.type_name) == (point.type_file, point.type_name)) {
                each.push(point);
            }
            typed = Some(point);
        }
        if each.len() == 1 {
            return Ok(typed);
        }
        // Only the arms of one conditional are a choice. Declarations apart, one in each block, are none.
        let choice = made[0].choice(model);
        let is_choice = choice.is_some() && made.iter().all(|local| local.choice(model) == choice);
        if let Some(branches) = branches {
            branches.extend(each.into_iter().map(|point| Point { choice: point.choice || is_choice, ..point }));
        }
        Ok(None)
    }

    /// What a local or a parameter is by the type that it is declared with.
    fn declared_name(self, reader: &Reader<'_, 'm>, declared: Declared<'m>, path: Option<Text>, branches: Option<&mut Vec<Point>>) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let Place { file, symbol, consumer } = reader.place;
        let (language, written) = (run.language_of(file), run.texts.get(declared.written));
        let type_name = match self.scoped_type_name(Some(written), language)?.filter(|name| *name != Text::EMPTY) {
            Some(name) => Some(self.unowned_path_leaf(name, file, Some(project_of(run, file)))?).filter(|name| *name != Text::EMPTY),
            None => None,
        };
        let follows_union = branches.is_some() && run.states(language, |stated| stated.candidate_type_unions);
        // `side: Either` where `type Either = Club | Player`: the names are read where the union is declared.
        let union = match (type_name, &self.tables.type_aliases) {
            (Some(name), Some(index)) if follows_union && declared.qualifier.is_none() => {
                let is_class =
                    |name: Text, near: FileId| Ok(self.tables.class_files.of(name).iter().any(|at| crate::languages::same_type_space(run, near, *at)));
                self.follow_union_alias(index, name, file, is_class)?
            }
            _ => None,
        };
        if (type_name.is_none() && declared.qualifier.is_none()) || union.is_some() {
            if let Some(branches) = branches.filter(|_| follows_union) {
                branches.extend(self.union_points(reader, declared, union.unwrap_or(Written { text: declared.written, file }))?);
            }
            return Ok(None);
        }
        let callable = reader.callable.map(|callable| callable.of(model));
        let mut point = Point::of_type(type_name.unwrap_or(Text::EMPTY), None, reader.name, consumer);
        if let Some(type_name) = type_name {
            let is_own = |own: &&model::ClassInfo| {
                run.class_name(own) == type_name && callable.is_some_and(|callable| callable.line < own.line && own.end_line <= callable.end_line)
            };
            let own_class =
                if run.states(language, |stated| stated.lexical_call_scope) { run.analysis(file).classes.of(model).iter().find(is_own) } else { None };
            if let Some(own) = own_class {
                // A class that the caller itself declares comes before an import and a namesake.
                (point.type_name, point.type_file) = (self.twins(file).class_key_in(run, own), Some(file));
            } else if let Some(nested) = self.nested_type_ref(consumer, type_name, file, true)? {
                (point.type_name, point.type_file) = (nested.class.name, Some(nested.class.file));
            } else {
                let of_callable = || callable.map(|callable| callable.line).filter(|_| self.caches.calls.call_at.get().is_none_or(|at| at.symbol != symbol));
                let line = declared.line.or_else(of_callable);
                let as_written = declared.param.and_then(|param| param.type_as_written).map_or(declared.written, Text::from);
                let scope = || self.namespace_scope(file, symbol);
                let found = self.typed_at_line(file, line, || self.type_ref_for(type_name, file, project_of(run, file), Some(&scope), Told::Is(as_written)))?;
                if let Some(found) = found {
                    (point.type_name, point.type_file, point.by_owner) = (found.class.name, Some(found.class.file), found.by_owner);
                }
            }
            // A bare constant in a file that declares the name twice is the declaration which the namespaces around reach.
            if let (Some(at), Some(callable), None) = (point.type_file, callable, own_class) {
                if point.type_name == type_name && !written.contains("::") {
                    let twin = self.lexical_twin_key((file, callable.line), type_name, TypeRef { name: type_name, file: at }, TwinSide::Class)?;
                    point.type_name = twin.unwrap_or(point.type_name);
                }
            }
            point.type_file = self.file_as_written(file, point, type_name, written, path)?;
        }
        point.qualifier = declared.qualifier;
        if declared.param.is_some_and(|param| declared.qualifier.is_none() && param.injected(model) != Some(true)) {
            let class = Some(consumer).filter(|consumer| *consumer != Text::EMPTY).and_then(|name| self.class_info(TypeRef { name, file }));
            let constructs = callable.zip(class).is_some_and(|(callable, class)| is_constructor(run, callable, class));
            if !constructs {
                point.container = Some(false);
            }
        }
        Ok(Some(point))
    }

    /// The file of the class where the declaration writes its namespace or its package: the one that declares it there and never
    /// that of a namesake.
    fn file_as_written(self, file: FileId, point: Point, type_name: Text, written: &str, path: Option<Text>) -> Res<Option<FileId>> {
        let run = self.run;
        let mut found = point.type_file;
        if point.type_name != type_name {
            return Ok(found);
        }
        let evidence = run.facts_for(run.language_of(file)).and_then(|stated| stated.class_names_by_evidence);
        if let (Some(path), Some(evidence)) = (path, evidence) {
            let candidates = self.nameable_class_files(type_name, file)?;
            if !candidates.is_empty() {
                let separator = run.text(evidence.of(run.model()).separator);
                match self.files_by_type_path(file, separator, run.texts.get(path), &candidates, 0)[..] {
                    [] => found = None,
                    [only] => found = Some(only),
                    _ => {}
                }
            }
        }
        if !written.is_empty() {
            match self.package_qualified_file(written, type_name, &|name| self.nameable_class_files(name, file), file)? {
                Told::Is(at) => found = Some(at),
                Told::Nothing if point.type_file.is_none() => found = None,
                Told::Nothing | Told::Unsaid => {}
            }
        }
        Ok(found)
    }

    /// The classes of a union, each one that the value may be. None where one of them is no class of the project: the value may
    /// be that one, and it may have the member.
    fn union_points(self, reader: &Reader<'_, 'm>, declared: Declared<'m>, union: Written) -> Res<Vec<Point>> {
        let run = self.run;
        let Place { file, symbol, consumer } = reader.place;
        let candidates = receiver_type_candidates(run.texts.get(union.text), run.language_of(file), run);
        let mut points = Vec::new();
        let container = declared.param.filter(|param| param.injected(run.model()) != Some(true)).map(|_| false);
        for name in candidates.map_or_else(Vec::new, |(names, _)| names) {
            let name = run.texts.keep(&name);
            let scope = || self.namespace_scope(file, symbol);
            let class = match self.nested_type_ref(consumer, name, union.file, true)? {
                Some(nested) => Some(nested.class),
                None => self.type_ref_for(name, union.file, project_of(run, file), Some(&scope), Told::Is(name))?.map(|found| found.class),
            };
            let Some(class) = class else { return Ok(Vec::new()) };
            let declared_name = self.declared_type_name(class.file, class.name)?;
            if !self.tables.class_at.has(class.file, declared_name) {
                return Ok(Vec::new());
            }
            points.push(Point { choice: true, container, ..Point::of_type(class.name, Some(class.file), name, consumer) });
        }
        Ok(points)
    }

    /// A name that the function neither binds nor takes: a local of a function around it, one of the module, a field.
    fn name_around(self, reader: &Reader<'_, 'm>, branches: Option<&mut Vec<Point>>) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let Place { file, symbol, consumer } = reader.place;
        let (language, name) = (run.language_of(file), reader.name);
        let callable = reader.callable.map(|callable| callable.of(model));
        let functions = run.analysis(file).functions.of(model);
        let in_setup = run.texts.get(symbol) == SETUP;
        if !in_setup && run.states(language, |stated| stated.module_locals_in_scope) {
            let binds = |function: &FunctionInfo| {
                let locals = function.local_types.map_or(&[][..], |locals| locals.of(model));
                locals.iter().any(|local| self.name_key(language, local.name.into()) == reader.key)
            };
            let around = |function: &FunctionInfo, callable: &FunctionInfo| {
                !run.text(function.name).starts_with('<') && function.line <= callable.line && callable.end_line <= function.end_line
            };
            if let Some(callable) = callable.filter(|_| reader.depth < MAX_OUTER_FUNCTIONS) {
                let is_apart = |function: &FunctionInfo| (function.line, function.end_line) != (callable.line, callable.end_line);
                let holding = functions.iter().filter(|function| around(function, callable) && is_apart(function) && binds(function));
                if let Some(outer) = holding.min_by_key(|function| i64::from(function.end_line) - i64::from(function.line)) {
                    if functions.iter().filter(|function| function.name == outer.name).count() == 1 {
                        return self.scoped_name(Place { symbol: outer.name.into(), ..reader.place }, name, reader.depth + 1, branches);
                    }
                }
            }
            // The function, or one that it is written in, binds the name anew: it is not the module's then.
            let rebinds = |function: &FunctionInfo| {
                let bound = function.bound_names(model).is_some_and(|names| names.of(model).iter().any(|bound| Text::from(*bound) == name));
                bound || function.params.of(model).iter().any(|param| self.name_key(language, param.name.into()) == reader.key)
            };
            let rebound =
                || callable.is_some_and(|callable| rebinds(callable) || functions.iter().any(|function| around(function, callable) && rebinds(function)));
            let setup = functions.iter().find(|function| run.text(function.name) == SETUP);
            if setup.is_some_and(binds) && !rebound() {
                return self.scoped_name(Place { symbol: run.texts.keep(SETUP), ..reader.place }, name, reader.depth, branches);
            }
        }
        // Where a field is written behind `this.` a bare name that the body does not type is a local or a global one.
        if run.states(language, |stated| stated.explicit_self_members) {
            return Ok(None);
        }
        if let Some(member) = self.receiver_member(file, reader.callable, name)? {
            return Ok(Some(member));
        }
        let method = run.texts.get(symbol).split_once('.').map_or(symbol, |(_, method)| run.texts.keep(method));
        if let Some(member) = self.own_member(file, consumer, name, Some(method))? {
            return Ok(Some(member));
        }
        let binds = |callable: &FunctionInfo| callable.bound_names(model).is_some_and(|names| names.of(model).iter().any(|bound| Text::from(*bound) == name));
        if run.states(language, |stated| stated.directory_names_shared) && callable.is_some_and(binds) {
            return Ok(None);
        }
        self.module_binding_point(file, consumer, name, callable.map(|callable| callable.line))
    }
}

/// Whether the local states neither a type nor a package nor a call: only another name, or what it is an element of.
fn states_nothing(local: &FunctionInfoLocalTypes, model: &model::Model) -> bool {
    said(local.r#type).is_none() && local.qualifier(model).and_then(said).is_none() && local.from.and_then(said).is_none()
}
