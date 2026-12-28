//! The methods that are declared for a type they do not stand in (C# `static … M(this Club club)`, Kotlin `fun Club.m()`).

use super::memo::Extension;
use crate::basics::limits::MAX_BASE_DEPTH;
use crate::basics::names::normalize_qualified_name;
use crate::classes::declaration::declared_supertypes;
use crate::classes::Hit;
use crate::groups::add_once;
use crate::languages::same_type_space;
use crate::tables::bare_supertype_name;
use crate::visible::packages::project_of;
use crate::{Cx, Res, Told, TypeRef};
use link_api::{NumberMap, Text};
use link_shared::only;
use model::{ClassInfo, FileAnalysis, FileId, FunctionInfo, ParamInfo};

/// A type and what it is by its supertypes, the nearest first.
struct Reached {
    names: Vec<Text>,
    classes: Vec<TypeRef>,
    /// Those of the classes that are told apart by their number of type parameters, and the type itself.
    twins: Vec<TypeRef>,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// What the file declares for a type it does not stand in, each with the parameter that is its receiver: the functions, then
    /// the methods with their class.
    pub(super) fn with_a_receiver(self, file: &'m FileAnalysis) -> impl Iterator<Item = (Option<&'m ClassInfo>, &'m FunctionInfo, &'m ParamInfo)> {
        let model = self.run.model();
        let bare = file.functions.of(model).iter().map(|function| (None, function));
        let of_class = |class: &'m ClassInfo| class.methods.of(model).iter().map(move |method| (Some(class), method));
        bare.chain(file.classes.of(model).iter().flat_map(of_class)).filter_map(|(class, function)| {
            let receiver = function.params.of(model).iter().find(|param| param.is_receiver(model) == Some(true))?;
            Some((class, function, receiver))
        })
    }

    /// The extensions of the run by their name.
    // port: src/core/symbol-linker.ts#buildExtensionIndex@6a078c17e4a8
    fn extensions(self, method: Text) -> &'r [Extension] {
        let run = self.run;
        let index = self.caches.rules.declared.extensions.get_or_init(|| {
            let mut index: NumberMap<Text, Vec<Extension>> = NumberMap::default();
            for file in run.files() {
                for (class, function, receiver) in self.with_a_receiver(file) {
                    let Some(bare) = self.receiver_type_name(receiver.r#type.map(|written| run.text(written)), file.language, false) else { continue };
                    let name = Text::from(function.name);
                    let symbol = class.map_or(name, |class| run.texts.member(run.class_name(class), function.name));
                    let written = receiver.r#type.map(Text::from);
                    let extension = Extension { file: file.file_path, symbol, line: function.line, receiver: bare, written };
                    index.entry(name).or_default().push(extension);
                }
            }
            index
        });
        index.get(&method).map_or(&[], Vec::as_slice)
    }

    /// The one extension of the name for the type or a supertype of it, where the type itself has no such member. `by_owner`:
    /// the type was written through its owner.
    ///
    /// A receiver that is written through its owner (`fun Pitch.Goal.widen()`) is the class at that path and never another one
    /// of its last name. Of a value whose type is written bare, only a class that this name reaches from the call is known to be
    /// that class.
    // port: src/core/symbol-linker.ts#extensionMethodFor@f5f8f789b42a
    pub(crate) fn extension_method_for(self, file: FileId, type_name: Text, type_file: Option<FileId>, method: Text, by_owner: bool) -> Res<Option<Hit>> {
        let run = self.run;
        let need_import = run.states(run.language_of(file), |stated| stated.extensions_need_import);
        let all: Vec<&Extension> = match type_name {
            Text::EMPTY => return Ok(None),
            _ => self.extensions(method).iter().filter(|one| same_type_space(run, file, one.file)).collect(),
        };
        if all.is_empty() {
            return Ok(None);
        }
        let reached = self.reached_types(type_name, type_file)?;
        let is_dotted = |one: &Extension| run.texts.get(one.receiver).contains('.');
        let through_owner = |one: &Extension| {
            let written = one.written.map(|written| run.texts.get(written));
            self.owner_path_type(run.texts.get(one.receiver), one.file, Some(project_of(run, one.file)), written)
        };
        let mut known = None;
        let mut hits = Vec::new();
        for one in all {
            if reached.names.contains(&one.receiver) {
                hits.push(one);
            } else if is_dotted(one) {
                if !through_owner(one)?.is_some_and(|class| reached.classes.contains(&class)) {
                    continue;
                }
                let is_known = match known {
                    Some(known) => known,
                    None => type_file != Some(file) || by_owner || self.bare_name_reaches(file, type_name)?,
                };
                known = Some(is_known);
                if is_known {
                    hits.push(one);
                }
            }
        }
        if need_import {
            let mut in_scope = Vec::new();
            for one in hits {
                if one.file == file || self.extension_in_scope(file, one)? {
                    in_scope.push(one);
                }
            }
            hits = in_scope;
        }
        // Beside `fun Pitch.Spot.widen()` for a base, the one that is written for the receiver's own class.
        if hits.len() > 1 && hits.iter().any(|one| is_dotted(one)) {
            let mut own = Vec::new();
            for one in &hits {
                let class = if is_dotted(one) {
                    through_owner(one)?
                } else {
                    self.type_ref_for(one.receiver, one.file, project_of(run, one.file), None, Told::Unsaid)?.map(|found| found.class)
                };
                if class.is_some_and(|class| reached.classes.first() == Some(&class)) {
                    own.push(*one);
                }
            }
            if !own.is_empty() {
                hits = own;
            }
        }
        // `this Outcome` beside `this Outcome<T>`: the nearest of the classes that one is written for.
        if let Some(type_file) = type_file.filter(|_| self.tables.arity_twins.has(self.plain(type_name))) {
            let receiver_of =
                |one: &&Extension| self.arity_twin(one.file, Some(one.line), one.written.map(|written| run.texts.get(written)), type_file, one.receiver);
            if let Some(receivers) = hits.iter().map(receiver_of).collect::<Option<Vec<_>>>() {
                let nearest = reached.twins.iter().find(|twin| receivers.contains(twin));
                let mut receivers = receivers.iter();
                hits.retain(|_| receivers.next() == nearest);
            }
        }
        Ok(only(hits).map(|one| Hit { file: one.file, symbol: one.symbol, line: one.line }))
    }

    /// Whether the file has the extension in scope: it imports the file that declares it, or it names the class around it
    /// (`using static League.Outer.Inner`), itself or by an import for its whole sub-project.
    // port: src/core/symbol-linker.ts#extensionInScope@7f68747c735a
    fn extension_in_scope(self, file: FileId, extension: &Extension) -> Res<bool> {
        if self.imports_file(file, extension.file)? {
            return Ok(true);
        }
        let (run, model, package) = (self.run, self.run.model(), self.package_of(extension.file));
        // What stands in no namespace is in scope everywhere.
        if package.is_empty() {
            return Ok(true);
        }
        let classes = run.analysis(extension.file).classes.of(model);
        let Some(holder) = classes.iter().find(|class| self.is_member_of(extension.symbol, run.class_name(class))) else { return Ok(false) };
        let mut around: Vec<&ClassInfo> = classes.iter().filter(|class| class.line < holder.line && class.end_line >= holder.end_line).collect();
        around.sort_by_key(|class| class.line);
        let names = around.into_iter().chain([holder]).map(|class| run.texts.get(run.class_name(class)));
        let qualified = normalize_qualified_name(&[package].into_iter().chain(names).collect::<Vec<_>>().join("."));
        let is_it = |name: Text| normalize_qualified_name(run.texts.get(name)) == qualified;
        let modules = run.imports_of(file).iter().filter_map(|import| Some(Text::from(import.in_scope?.of(model).module)));
        Ok(modules.into_iter().any(is_it) || self.project_imports_of(file).iter().any(|name| is_it(*name)))
    }

    /// The type with its declared supertypes, level by level. A class that extends its namesake of another number of type
    /// parameters is a step of its own.
    fn reached_types(self, type_name: Text, type_file: Option<FileId>) -> Res<Reached> {
        let run = self.run;
        let mut level: Vec<TypeRef> = type_file.map(|file| TypeRef { name: type_name, file }).into_iter().collect();
        let mut reached = Reached { names: vec![self.plain(type_name)], classes: level.clone(), twins: level.clone() };
        for _ in 0..MAX_BASE_DEPTH {
            let mut next = Vec::new();
            for class in level {
                let Some(id) = self.class_of(class) else { continue };
                let info = id.of(run.model());
                for written in declared_supertypes(run, info, run.analysis(class.file)) {
                    let text = run.texts.get(written);
                    let bare = bare_supertype_name(text);
                    if bare.is_empty() {
                        continue;
                    }
                    let name = run.texts.keep(bare);
                    let twin_file = if self.tables.arity_twins.has(name) { self.file_of_supertype(text, class.file, Some(id), None)? } else { None };
                    let twin = twin_file.and_then(|file| self.arity_twin(class.file, Some(info.line), Some(text), file, name));
                    if twin.map_or_else(|| reached.names.contains(&name), |twin| reached.twins.contains(&twin)) {
                        continue;
                    }
                    add_once(&mut reached.names, name);
                    reached.twins.extend(twin);
                    let class = match twin {
                        Some(twin) => Some(twin),
                        None => self.file_of_supertype(text, class.file, Some(id), None)?.map(|file| TypeRef { name, file }),
                    };
                    next.extend(class);
                }
            }
            reached.classes.extend(&next);
            if next.is_empty() {
                break;
            }
            level = next;
        }
        Ok(reached)
    }
}
