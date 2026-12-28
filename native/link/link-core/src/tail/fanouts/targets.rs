//! The method of a class that a requirement of the name is linked to, once the overloads beside it are asked too.

use super::overloads::{body_answering, implementing_overloads, Requirement};
use super::requirement::takes_count_of;
use crate::classes::Hit;
use crate::contracts::class_type_parameters;
use crate::{Cx, Link, Res, TypeRef};
use link_api::Text;
use model::{trim, ClassInfo, Confidence, FileId, FunctionInfo, Id, SymbolLinkRelation, SymbolLinkStrategy};

/// A body that answers a requirement.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct Target {
    pub at: Hit,
    /// Its line was chosen among those of the overloads.
    pub chosen: bool,
}

impl From<Hit> for Target {
    fn from(at: Hit) -> Self {
        Target { at, chosen: false }
    }
}

/// A requirement with the type that states it, where that is known.
#[derive(Clone, Copy)]
pub(super) struct Stated {
    pub method: Id<FunctionInfo>,
    pub by: Option<Id<ClassInfo>>,
    pub file: FileId,
}

/// The methods of one name in a class.
struct Beside {
    class: Id<ClassInfo>,
    name: Text,
    candidates: Vec<Id<FunctionInfo>>,
}

impl<'m> Cx<'_, 'm> {
    /// The link from a requirement to a body that answers it. It only helps to read a trace: an interface does not depend on
    /// the classes that implement it, so the graph of the dependencies leaves the link out.
    // port: src/core/symbol-linker.ts#fanoutLink@7097058fbc9b
    pub(super) fn fanout_link(self, from: Hit, name: Text, to: Target) -> Link {
        let target = Hit { symbol: self.plain(to.at.symbol), ..to.at };
        Link {
            confidence: Some(Confidence::Inferred),
            strategy: SymbolLinkStrategy::InterfaceFanout,
            relation: SymbolLinkRelation::Implements,
            navigational: true,
            chosen: to.chosen,
            ..Link::between((from.file, from.symbol, from.line), name, target)
        }
    }

    /// The overloads of the class of the target that a requirement fans out to, each on its own line: the target alone where
    /// nothing tells them apart, none where no overload of the class takes the parameters of the requirement. In a language
    /// without overloads it is the one body that answers it.
    // port: src/core/symbol-linker.ts#fanoutOverloads@33b9f1d99e72
    pub(super) fn fanout_overloads(self, target: Hit, stated: Stated) -> Res<Vec<Target>> {
        let (run, model) = (self.run, self.run.model());
        let Some(Beside { class, name, candidates }) = self.overloads_beside(target) else { return Ok(vec![target.into()]) };
        let on_line = |own: Id<FunctionInfo>| Target { at: Hit { line: own.of(model).line, ..target }, chosen: true };
        let requirement = stated.method.of(model);
        if self.has_one_body_per_name(target.file) {
            // A target that is none of these is of another class of the name in the file.
            let is_declared = candidates.iter().any(|own| own.of(model).line == target.line);
            let body = is_declared.then(|| body_answering(run, requirement, &candidates)).flatten();
            return Ok(vec![body.map_or(target.into(), on_line)]);
        }
        let names_of =
            |class: Id<ClassInfo>| -> Vec<&str> { class_type_parameters(run, class.of(model)).of(model).iter().map(|name| run.text(*name)).collect() };
        let methods = stated.by.map(|by| by.of(model).methods).unwrap_or_default();
        let siblings = methods.ids().filter(|own| *own != stated.method && own.of(model).name == requirement.name).collect();
        let letters = stated.by.map(names_of).unwrap_or_default();
        // Asked only for a method that has a type parameter of its interface as a parameter.
        let generic = stated.by.filter(|_| {
            let mut written = requirement.params.of(model).iter().map(|param| {
                let as_written = || param.r#type.map(|written| trim(run.text(written))).map(|written| written.strip_suffix('?').unwrap_or(written));
                param.type_parameter(model).map(|letter| run.text(letter)).or_else(as_written).unwrap_or_default()
            });
            !letters.is_empty() && written.any(|written| letters.contains(&written))
        });
        // The declaration of a type has the list of its type parameters, and any part of it has aliases: `class` may be an
        // extension.
        let whole = self.type_parts_of(class, target.file)?;
        let declaration = whole.iter().copied().find(|part| part.of(model).extension.is_none()).unwrap_or(class);
        let (type_arguments, elsewhere) = match generic {
            Some(by) => {
                let parts = self.other_parts(class, target.file).into_iter();
                let of_name = |own: &Id<FunctionInfo>| Text::from(own.of(model).name) == name;
                (self.type_arguments_over(class, target.file, by, stated.file)?, parts.flat_map(|part| part.of(model).methods.ids().filter(of_name)).collect())
            }
            None => Default::default(),
        };
        let asked = Requirement {
            method: stated.method,
            letters: &letters,
            candidates,
            class_letters: &names_of(declaration),
            same: self.same_of(target.file)?,
            count_binds: self.count_binds(target.file, stated.file),
            siblings,
            bindings: self.member_aliases_of(&whole),
            type_arguments,
            elsewhere,
        };
        Ok(implementing_overloads(run, &asked).map_or_else(|| vec![target.into()], |own| own.into_iter().map(on_line).collect()))
    }

    /// Whether the class of the target may override the abstract method: one of its methods of the name takes as many arguments.
    /// The types are not asked. An override may spell one of them in another way, and the class then still runs the call.
    // port: src/core/symbol-linker.ts#mayOverrideByCount@2d95b8b77949
    pub(super) fn may_override_by_count(self, target: Hit, requirement: &FunctionInfo, file: FileId) -> bool {
        if !self.count_binds(target.file, file) {
            return true;
        }
        let candidates = self.overloads_beside(target).map_or_else(Vec::new, |beside| beside.candidates);
        candidates.is_empty() || candidates.iter().any(|own| takes_count_of(self.run, requirement, own.of(self.run.model())))
    }

    /// The part of the class that declares the target, and every method of its name that the class has in that file. `None`
    /// where no class was read there.
    // port: src/core/symbol-linker.ts#overloadsBeside@c7080be37e1d
    fn overloads_beside(self, target: Hit) -> Option<Beside> {
        let (run, model, file) = (self.run, self.run.model(), target.file);
        let (owner, name) = self.cut_at_last_dot(target.symbol)?;
        let last = || run.texts.get(owner).rsplit_once('.').and_then(|(_, last)| run.texts.find(last));
        let declared = self.class_of(TypeRef { name: owner, file }).or_else(|| self.class_of(TypeRef { name: last()?, file }))?;
        let named = || self.class_parts_named(file).of(run.class_name(declared.of(model)));
        let of_name = |own: &Id<FunctionInfo>| Text::from(own.of(model).name) == name;
        let methods = |class: Id<ClassInfo>| class.of(model).methods.ids().filter(of_name);
        // The class by that name can be a namesake without the method, such as a companion: the overloads stand beside the
        // target.
        let is_namesake = !self.has_one_body_per_name(file) && methods(declared).next().is_none();
        let has_target = |part: &Id<ClassInfo>| methods(*part).any(|own| own.of(model).line == target.line);
        let class = is_namesake.then(|| named().find(has_target)).flatten().unwrap_or(declared);
        // The extensions of the class in the file declare overloads too.
        let extends = |class: Id<ClassInfo>| class.of(model).extension.is_some();
        let parts: Vec<_> = named().filter(|part| *part == class || extends(*part) || extends(class)).collect();
        let parts = if parts.len() > 1 { parts } else { vec![class] };
        Some(Beside { class, name, candidates: parts.into_iter().flat_map(methods).collect() })
    }

    /// Whether the number of arguments tells a requirement of one file from a method of the other. Never where a class has one
    /// body for a name: that one may take fewer arguments than it is passed.
    // port: src/core/symbol-linker.ts#countBinds@5ddc2824aa77
    fn count_binds(self, file: FileId, of_requirement: FileId) -> bool {
        let language = self.run.language_of(file);
        language == self.run.language_of(of_requirement) && self.run.states(language, |stated| stated.overloaded_members) && !self.has_one_body_per_name(file)
    }

    /// Whether a class of the file has one body for a name, as its language has no overloads.
    fn has_one_body_per_name(self, file: FileId) -> bool {
        self.run.call_facts(self.run.language_of(file)).is_some_and(|facts| facts.no_overloads == Some(true))
    }

    /// The aliases that the parts of a type declare. A name that two parts give to different types binds nothing.
    // port: src/core/symbol-linker.ts#memberAliasesOf@bebcee31cfea
    // port: src/extractors/shared/agreed-entries.ts#agreedEntries@42ab8bbd4f1e
    fn member_aliases_of(self, parts: &[Id<ClassInfo>]) -> Vec<(&'m str, &'m str)> {
        let (run, model) = (self.run, self.run.model());
        let mut found: Vec<(&str, Option<&str>)> = Vec::new();
        for alias in parts.iter().flat_map(|part| part.of(model).member_type_aliases(model).unwrap_or_default().rows(model)) {
            let (name, value) = (run.text(alias.key), run.text(alias.value));
            match found.iter_mut().find(|(known, _)| *known == name) {
                Some((_, known)) => *known = known.filter(|known| *known == value),
                None => found.push((name, Some(value))),
            }
        }
        found.into_iter().filter_map(|(name, value)| Some((name, value?))).collect()
    }
}
