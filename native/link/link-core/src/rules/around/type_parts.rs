//! What a call builds where its link rests on a part that only adds to a type (`extension Club { … }`, an `impl` block): the
//! type itself, or a constructor that one of its parts adds.

use crate::basics::fit::passed_params;
use crate::calls::FitDef;
use crate::catalogs::class_catalog::own_constructor;
use crate::catalogs::class_catalog::parts::{Declaration, Reached};
use crate::classes::declaration::{is_constructor, is_type_part};
use crate::classes::plain_symbol;
use crate::languages::same_type_space;
use crate::link::relation_for_strategy;
use crate::rules::classes::behind_new;
use crate::visible::packages::project_of;
use crate::{Cx, Fit, Link, Res, Site};
use link_api::Text;
use model::LanguagePluginManifestBindingLabels as BindingLabels;
use model::{CallInfoConstruction, ClassInfo, Confidence, FileId, FunctionInfo, FunctionInfoVisibility, Id, Num, SymbolLinkStrategy};
use std::rc::Rc;

impl<'r, 'm> Cx<'r, 'm> {
    /// A link that rests on a part of a type: a call that names the type builds no part. The declaration of the type takes it
    /// where the caller sees one, with the constructor that the class or a part of it declares for the call. A type that no
    /// file of the project declares is a library's where the parts of the language extend those: the call builds it through a
    /// constructor that a part adds (`extension Color { init(hex:) }`) or through one of the library, which is no link.
    /// Elsewhere the declaration is one that the reader did not see (a macro's, a generated file's), and the part stands for
    /// it. A reference (the handler of a route) moves to the declaration only.
    // port: src/core/symbol-linker.ts#offTypePart@c367a90bbe4c
    pub(crate) fn off_type_part(self, site: Site<'m>, link: Link) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), link.target_file);
        let (name, reference) = (link.target_symbol, site.reference);
        let mut parts = self.class_parts_named(file).of(name);
        let Some(part) = parts.find(|class| class.of(model).line == link.target_line && is_type_part(run, class.of(model))) else {
            return if reference { Ok(Some(link)) } else { self.onto_added_initializer(site, link).map(Some) };
        };
        let rest = Link { target_column: None, ..link };
        let extends_library = run.states(run.language_of(file), |facts| facts.parts_extend_library_types);
        let declared = if extends_library { self.declaration_seen(site.file, name, file)? } else { self.declaration_added_to(site, part, file)? };
        let Some(declared) = declared else {
            return if reference || !extends_library { Ok(Some(link)) } else { self.part_initializer(site, rest, name, None) };
        };
        let elsewhere = declared.file != site.file;
        let class = declared.class.of(model);
        let guessed = elsewhere && !declared.stated && rest.confidence == Some(Confidence::Extracted);
        let mut moved = Link { target_file: declared.file, target_symbol: run.class_name(class), target_line: class.line, ..rest };
        if elsewhere && !reference {
            moved.strategy = SymbolLinkStrategy::Constructor;
            moved.relation = relation_for_strategy(moved.strategy);
        }
        if guessed {
            moved.confidence = Some(Confidence::Inferred);
        }
        if reference {
            return Ok(Some(moved));
        }
        if self.labels_bind(site.file) {
            return Ok(Some(self.part_initializer(site, moved, name, Some(declared))?.unwrap_or(moved)));
        }
        // A constructor that is defined outside the class (`Club::Club(int id)` in a file beside the header) is what runs.
        let spelled_new = behind_new(run.texts.get(site.name)).is_some();
        let part = part.of(model);
        let is_literal = site.call.construction(model) == Some(CallInfoConstruction::Literal);
        let constructor = if is_literal { None } else { own_constructor(run, part, run.language_of(file), spelled_new) };
        if let (Some(constructor), Some(count)) = (constructor, site.call.arg_count) {
            let group: Vec<FitDef> = part.methods.of(model).iter().filter(|method| method.name == constructor.name).map(|method| self.taking(method)).collect();
            let fits = self.overloads_fitting(&group, &Fit { count: Some(count.get()), ..Fit::default() }, &[])?;
            // The part starts at its constructor: which one the call takes is settled when the overload is chosen.
            if fits.iter().any(|fit| group[*fit].line == link.target_line) {
                return Ok(Some(link));
            }
            if let Some(first) = fits.first() {
                return self.on_constructor(rest, name, (constructor.name.into(), group[*first].line)).map(Some);
            }
        }
        self.construction_of(moved, site, Some(class)).map(Some)
    }

    /// Whether the labels of the arguments say in the file which parameter each one is for.
    fn labels_bind(self, file: FileId) -> bool {
        let stated = self.run.facts_for(self.run.language_of(file)).and_then(|facts| facts.binding_labels);
        !matches!(stated, None | Some(BindingLabels::Boolean(false)))
    }

    /// The definition as one that a call is held against.
    fn taking(self, method: &'m FunctionInfo) -> FitDef<'m> {
        let model = self.run.model();
        FitDef { line: method.line, params: passed_params(model, method.params).collect(), variadic: method.variadic(model).is_some(), min: None, max: None }
    }

    /// What builds a type and rests on its declaration, or on a constructor that a file of the type's folder writes. Where the
    /// labels of a call bind, a constructor that a part in any folder adds takes a call which none of the declaration accepts,
    /// and the type itself takes one that nobody writes (of a raw value, of all its members). Any other link stays.
    // port: src/core/symbol-linker.ts#ontoAddedInitializer@b00808557e14
    fn onto_added_initializer(self, site: Site<'m>, link: Link) -> Res<Link> {
        let (run, model) = (self.run, self.run.model());
        let binds = || self.labels_bind(site.file);
        if link.strategy != SymbolLinkStrategy::Constructor || site.call.arg_count.is_none() || !binds() {
            return Ok(link);
        }
        let written = plain_symbol(run.texts.get(link.target_symbol));
        let built = |name: &str| {
            let name = run.texts.find(name)?;
            let is_it = |class: &ClassInfo| {
                let of_line = |method: &FunctionInfo| method.line == link.target_line && is_constructor(run, method, class);
                if run.texts.get(name) == written {
                    class.line == link.target_line
                } else {
                    class.methods.of(model).iter().any(of_line)
                }
            };
            let of_name = !self.tables.class_files.of(name).is_empty() && self.class_parts_named(link.target_file).of(name).any(|class| is_it(class.of(model)));
            of_name.then_some(name)
        };
        let owner = || written.rsplit_once('.').map(|(owner, _)| owner).filter(|owner| !owner.is_empty());
        let Some(name) = built(&written).or_else(|| built(owner()?)) else { return Ok(link) };
        if self.tables.class_files.of(name).len() < 2 {
            return Ok(link);
        }
        let Some(declared) = self.declaration_in(link.target_file, name)? else { return Ok(link) };
        let class = Link { target_symbol: name, target_line: declared.class.of(model).line, target_column: None, ..link };
        Ok(self.part_initializer(site, class, name, Some(declared))?.unwrap_or(class))
    }

    /// The declaration that a part adds to, where a part belongs to a type of the project: the one that the caller's own import
    /// of the name leads to, else the one that the file of the part names. None where neither does: the declaration is one that
    /// the reader missed, and a namesake elsewhere in the project is not it.
    // port: src/core/symbol-linker.ts#declarationOfPart@671ff8da7651
    fn declaration_added_to(self, site: Site<'m>, part: Id<ClassInfo>, part_file: FileId) -> Res<Option<Declaration>> {
        let run = self.run;
        let name = run.texts.get(site.name);
        let path = behind_new(name).unwrap_or(name).split('<').next().unwrap_or_default();
        let steps = |path: &'r str| path.split("::").flat_map(|step| step.split('.')).collect::<Vec<_>>();
        let path = steps(path);
        let holder = path.len().checked_sub(2).map(|at| path[at]).filter(|holder| !holder.is_empty());
        // `MatchEvent::Goal { … }` builds what the type `MatchEvent` holds (a variant), never the type `Goal` that the part adds
        // to.
        if let Some(holder) = holder {
            let is_class = run.texts.find(holder).is_some_and(|holder| !self.tables.class_files.of(holder).is_empty());
            if is_class && !steps(run.texts.get(run.class_name(part.of(run.model())))).contains(&holder) {
                return Ok(None);
            }
        }
        let written = path.last().and_then(|written| run.texts.find(written)).filter(|_| site.file != part_file);
        if let Some(written) = written.filter(|written| run.imports_of(site.file).iter().any(|import| run.specifiers(import).has(*written))) {
            if let Some(own) = self.imported_declaration(site.file, written, &mut Reached::default())? {
                return Ok(Some(own));
            }
        }
        self.declaration_part_names(part, part_file)
    }

    /// The project's declaration of the type that a part adds to, where a part may add to a type of a library, as the caller
    /// sees it: that of the part's own file, else the one its name means, else the one of a language whose types such parts
    /// extend too, never one of a module that the caller does not import. Of a class that a header declares and another file
    /// implements it is the one that holds the methods.
    // port: src/core/symbol-linker.ts#declarationSeen@10e4d7aa13aa
    fn declaration_seen(self, file: FileId, name: Text, part_file: FileId) -> Res<Option<Declaration>> {
        let (run, model) = (self.run, self.run.model());
        let near = match self.declaration_in(part_file, name)? {
            Some(near) => Some(near),
            None => match self.type_file_for(name, file, project_of(run, file), name)? {
                Some(there) => self.declaration_in(there, name)?,
                None => None,
            },
        };
        if let Some(near) = near {
            if !self.module_unseen(file, near.file, name)? {
                return Ok(Some(near));
            }
        }
        let declarations = self.caches.rules.around.declarations_of.get_or_try(name, || {
            let found = self.tables.class_files.of(name).iter().map(|other| self.declaration_in(*other, name));
            found.filter_map(Result::transpose).collect::<Res<Rc<[Declaration]>>>()
        })?;
        let shared = |file| run.states(run.language_of(file), |facts| facts.parts_extend_library_types);
        let mut seen = Vec::new();
        for declared in declarations.iter() {
            let other = declared.file;
            if self.is_nameable_from(other, name, file)?
                && (same_type_space(run, part_file, other) || (shared(part_file) && shared(other)))
                && self.part_visible(file, other)?
                && !self.module_unseen(file, other, name)?
            {
                seen.push(*declared);
            }
        }
        let mut bodies = seen.iter().filter(|declared| !declared.class.of(model).methods.is_empty());
        Ok(match (&seen[..], bodies.next(), bodies.next()) {
            ([one], ..) => Some(*one),
            (_, Some(one), None) => Some(*one),
            _ => None,
        })
    }

    /// The constructor of the type that the labels of the call fit: one that the declaration writes, else one that its parts
    /// add (`Kit(number: 7)` beside `extension Kit { init(number: Int) }`) in a file that the caller sees. Of several it is the
    /// one of the caller's file, else of its module, else as a guess that of the part which the link rests on, or the first of
    /// the module. Else it is the first of the declaration: the choice of an overload settles that. None where nobody writes
    /// one, the call states no arguments, or its labels do not bind.
    // port: src/core/symbol-linker.ts#partInitializer@1c3d6ea4eac7
    fn part_initializer(self, site: Site<'m>, link: Link, name: Text, declared: Option<Declaration>) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let language = run.language_of(file);
        if site.call.arg_count.is_none() || !self.labels_bind(file) {
            return Ok(None);
        }
        let count = site.call.arg_count.filter(|_| site.call.arg_count_approximate.is_none()).map(Num::get);
        let fit = Fit { count, ..Fit::bound(run, site.call) };
        let resting = |target_file: FileId, (of, line): (Text, u32)| {
            let certain = target_file == file || link.confidence != Some(Confidence::Extracted);
            let confidence = if certain { link.confidence } else { Some(Confidence::Inferred) };
            Ok(Link { confidence, ..self.on_constructor(Link { target_file, ..link }, name, (of, line))? })
        };
        let taken = |other: FileId, parts: bool| -> Res<Option<Link>> {
            let classes = self.class_parts_named(other).of(name).map(|class| class.of(model)).filter(|class| is_type_part(run, class) == parts);
            let seen = |method: &FunctionInfo| other == file || method.visibility != Some(Some(FunctionInfoVisibility::Private));
            let of_class = |class: &'m ClassInfo| class.methods.of(model).iter().filter(move |method| is_constructor(run, method, class));
            let methods: Vec<&FunctionInfo> = classes.flat_map(of_class).filter(|method| seen(method)).collect();
            let group: Vec<FitDef> = methods.iter().map(|method| self.taking(method)).collect();
            let first = self.overloads_fitting(&group, &fit, &[])?.first().map(|first| methods[*first]);
            first.map(|first| resting(other, (first.name.into(), first.line))).transpose()
        };
        let own = declared.filter(|declared| run.language_of(declared.file) == language);
        // Every declaration of the name in that file: two of them, for two builds, write constructors of their own.
        if let Some(own) = own {
            if let Some(written) = taken(own.file, false)? {
                return Ok(Some(written));
            }
        }
        let mut added: Vec<Link> = Vec::new();
        for other in self.tables.class_files.of(name) {
            if run.language_of(*other) == language && self.part_visible(file, *other)? {
                added.extend(taken(*other, true)?);
            }
        }
        // The module of a file: its package, or its sub-project where it states none.
        let module = |file: FileId| run.analysis(file).package_name(model).map(Text::from).ok_or_else(|| project_of(run, file));
        let mut beside = added.iter().filter(|link| module(link.target_file) == module(file));
        let (first, second) = (beside.next(), beside.next());
        let of_file = |file: FileId| added.iter().find(|link| link.target_file == file);
        let nearest = if let [one] = &added[..] { Some(one) } else { of_file(file).or(first.filter(|_| second.is_none())) };
        if let Some(nearest) = nearest {
            return Ok(Some(*nearest));
        }
        if let Some(rested) = of_file(link.target_file).or(first) {
            return Ok(Some(Link { confidence: Some(Confidence::Ambiguous), ..*rested }));
        }
        // None fits a type that writes its own: the choice of an overload settles what the call builds, an inherited one or a
        // library's namesake.
        let Some(own) = own else { return Ok(None) };
        let class = own.class.of(model);
        let first = class.methods.of(model).iter().find(|method| is_constructor(run, method, class));
        first.map(|first| resting(own.file, (first.name.into(), first.line))).transpose()
    }
}

#[cfg(test)]
mod tests;
