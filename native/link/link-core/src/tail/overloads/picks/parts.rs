//! The other parts of a class, which hold overloads of the name too, and the initializers that no part writes.

use super::super::{Body, Choice, Group, Line, LinkId, Overload, OverloadId, Picking};
use super::no_longer_sure;
use crate::classes::declaration::is_constructor;
use crate::tables::TypeRef;
use crate::visible::project_of;
use crate::{Fit, Res};
use link_api::{is_said, NumberMap, NumberTable, Text};
use model::{ClassInfo, ClassInfoKind, FileId, SymbolLinkRelation, SymbolLinkStrategy};
use std::rc::Rc;

/// The line that stands for the overload at this place of a list from other files: one that no file has, since a line is all
/// that a choice names (`-1 - i`).
fn line_elsewhere(place: usize) -> Line {
    Line { past: u32::MAX, line: place as u32 }
}

impl<'m> Picking<'_, '_, 'm> {
    /// The files that have a group of the symbol, in the order of the groups.
    fn files_of_group(&self, symbol: Text) -> Rc<[FileId]> {
        let files = self.picks.group_files.get_or_init(|| {
            let mut files: NumberTable<Text, Vec<FileId>> = NumberTable::default();
            for ((file, symbol), _) in self.groups.overloads.rows() {
                files.get_or_set(*symbol, Vec::new).push(*file);
            }
            let mut by_symbol: NumberMap<Text, Rc<[FileId]>> = NumberMap::default();
            files.rows().iter().for_each(|(symbol, files)| {
                by_symbol.insert(*symbol, files.as_slice().into());
            });
            by_symbol
        });
        files.get(&symbol).cloned().unwrap_or_else(|| [].into())
    }

    /// The other files of the sub-project that give the member of the link overloads, where one of the two extends the type.
    pub(super) fn part_files_of(&self, link: LinkId) -> Vec<FileId> {
        let (cx, run) = (self.cx, self.cx.run);
        let of = self.link(link);
        let Some((owner, _)) = cx.cut_at_last_dot(of.target_symbol) else { return Vec::new() };
        let files = self.files_of_group(of.target_symbol);
        if files.iter().all(|file| *file == of.target_file) {
            return Vec::new();
        }
        let is_part = |file: FileId| {
            let classes = run.analysis(file).classes.of(run.model());
            classes.iter().any(|class| class.extension.is_some() && run.class_name(class) == owner)
        };
        let from = of.target_file;
        let is_alike = |file: FileId| project_of(run, file) == project_of(run, from) && run.language_of(file) == run.language_of(from);
        files.iter().copied().filter(|file| *file != from && is_alike(*file) && (is_part(*file) || is_part(from))).collect()
    }

    fn move_to_part(&self, link: LinkId, to: OverloadId) {
        let (file, line) = (self.overload(to).file, self.overload(to).line);
        self.picks.moved_to_part.borrow_mut().insert(link);
        self.change(link, |link| {
            link.target_file = file;
            no_longer_sure(link);
        });
        self.rest_at(link, line);
    }

    /// Where labels bind, the arguments choose among the overloads of every part of the type as they do in one file. Whether
    /// another part holds the one that they choose: the link is then moved there. `own` are those of its file that are still in
    /// question. It stays where they settle on none, or where two files declare the name of the type.
    pub(super) fn chosen_elsewhere(&self, link: LinkId, own: &[OverloadId], class_link: bool) -> Res<bool> {
        let (cx, run) = (self.cx, self.cx.run);
        let of = self.link(link);
        let has_moved = self.picks.moved_to_part.borrow().contains(&link);
        if has_moved || of.strategy == SymbolLinkStrategy::ValueFlow || self.calls_language(of.target_file).is_none() || !cx.labels_bind(of.target_file) {
            return Ok(false);
        }
        let files = self.part_files_of(link);
        if files.is_empty() {
            return Ok(false);
        }
        let sites = self.sites_of_link(link)?;
        let mut added: Vec<OverloadId> = Vec::new();
        for file in files {
            if cx.part_visible(of.source_file, file)? {
                let group = self.group(file, of.target_symbol);
                added.extend(group.iter().flat_map(|group| group.iter()).filter(|overload| {
                    let of_part = self.overload(**overload);
                    (!of_part.private || of_part.file == of.source_file) && of_part.function.property(run.model()).is_none()
                }));
            }
        }
        let added: Group = added.into();
        let mut others: Vec<OverloadId> = Vec::new();
        for overload in added.iter() {
            for site in sites.iter() {
                if !self.refuses_type_argument(*overload, site, &added, link)? {
                    others.push(*overload);
                    break;
                }
            }
        }
        let Some((owner, _)) = cx.cut_at_last_dot(of.target_symbol).filter(|_| !others.is_empty()) else { return Ok(false) };
        let project = project_of(run, of.target_file);
        let declares = |file: &&FileId| project_of(run, **file) == project && cx.declaration_in(**file, owner).is_some();
        if cx.tables.class_files.of(owner).iter().filter(declares).count() > 1 {
            return Ok(false);
        }
        let mut all = own.to_vec();
        for (place, other) in others.iter().enumerate() {
            let part = self.overload(*other);
            let Ok(line) = u32::try_from(part.line.spelled()) else { outside!(4386) };
            let defined = Some(Body { file: part.file, line, symbol: None });
            all.push(self.overloads.add(Overload { line: line_elsewhere(place), defined, ..part.clone() }));
        }
        let Some(Choice::One { line, unconfirmed: false }) = self.choose(&all, link, class_link)? else { return Ok(false) };
        let Some(chosen) = (0..others.len()).find(|place| line_elsewhere(*place) == line) else { return Ok(false) };
        self.move_to_part(link, others[chosen]);
        Ok(true)
    }

    /// Where labels bind and no overload of the link's file takes the calls: moves the link to the one part in another file
    /// whose own overloads take the labels of all of them, or of several parts to the overload that the arguments choose. Says
    /// whether it did.
    pub(super) fn part_elsewhere(&self, link: LinkId, labels: &[Fit]) -> Res<bool> {
        if self.picks.moved_to_part.borrow().contains(&link) {
            return Ok(false);
        }
        let mut hits: Vec<OverloadId> = Vec::new();
        for file in self.part_files_of(link) {
            let group = self.group(file, self.link(link).target_symbol).unwrap_or_else(|| [].into());
            for overload in group.iter() {
                if self.takes_all_labels(*overload, labels)? {
                    hits.push(*overload);
                    break;
                }
            }
        }
        match hits[..] {
            [] => Ok(false),
            [only] => {
                self.move_to_part(link, only);
                Ok(true)
            }
            _ => self.chosen_elsewhere(link, &[], false),
        }
    }

    /// Whether the labels of every one of the calls fit the parameters of the overload.
    fn takes_all_labels(&self, overload: OverloadId, labels: &[Fit]) -> Res<bool> {
        for call in labels {
            if self.labels_fit(&[overload], call)?.is_empty() {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Whether the class inherits the initializers of a library: each one that it declares hands on to another.
    fn inherits_library_inits(&self, class: &'m ClassInfo, owner: Text) -> Res<bool> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let is_other = |method: &model::FunctionInfo| method.convenience(model).is_some() || !is_constructor(run, method, class);
        Ok(self.has_library_above(owner)? && class.methods.of(model).iter().all(is_other))
    }

    /// Whether a type above the class is one of a library.
    fn has_library_above(&self, class: Text) -> Res<bool> {
        let run = self.cx.run;
        let above = self.cx.type_hierarchy()?.ancestors(run, run.texts.get(class));
        Ok(above.is_some_and(|above| above.library_reached))
    }

    /// Whether the calls build with no argument a class over one of a library whose own labelled constructors all take some: the
    /// initializer of the library then runs and hands on to one of the class's own. The link stays where it is, on an initializer
    /// in the body of the class: one of an extension never takes what is handed on.
    pub(super) fn inherited_empty_init(&self, link: LinkId, list: &[OverloadId]) -> Res<bool> {
        let (cx, model) = (self.cx, self.cx.run.model());
        let of = self.link(link);
        let is_labelled = list.first().is_some_and(|first| self.overload(*first).labelled);
        if of.relation != SymbolLinkRelation::Instantiates || !is_labelled || list.iter().any(|overload| self.overload(*overload).min == 0) {
            return Ok(false);
        }
        let Some((owner, _)) = cx.cut_at_last_dot(of.target_symbol) else { return Ok(false) };
        // An extension in the same file shares the name.
        let class = match cx.class_info(TypeRef { name: owner, file: of.target_file }) {
            Some(class) if class.extension.is_some() => self.class_declared_in(of.target_file, owner)?,
            class => class,
        };
        let line = self.line_of(link);
        let holds = |class: &&ClassInfo| is_said(class.extends.map(Text::from)) && Line::of(class.line) <= line && line <= Line::of(class.end_line);
        let Some(class) = class.filter(|class| class.extension.is_none()).filter(holds) else { return Ok(false) };
        // Where none of its own takes what is handed on, the inherited one builds the class ([`Picking::implicit_initializer`]).
        if !self.has_library_above(owner)? || self.inherits_library_inits(class, owner)? {
            return Ok(false);
        }
        let sites = self.sites_of_link(link)?;
        let is_empty =
            |call: &model::CallInfo| call.trailing_closure(model).is_none() && call.arg_labels(model).is_none_or(|labels| labels.of(model).is_empty());
        Ok(!sites.is_empty() && sites.iter().all(|site| site.arg_count(model) == Some(0) && is_empty(site.call.of(model))))
    }

    /// Whether the calls, whose labels fit no initializer of the project, build the class by the one that nobody writes: that of a
    /// type whose own body declares none, which takes its properties, or one that is inherited. The link then rests on the type.
    pub(super) fn implicit_initializer(&self, link: LinkId, labels: &[Fit]) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let cut = cx.cut_at_last_dot(of.target_symbol).filter(|_| of.relation == SymbolLinkRelation::Instantiates);
        let Some((owner, _)) = cut else { return Ok(false) };
        let from = of.target_file;
        let others = cx.tables.class_files.of(owner).iter().copied().filter(|file| *file != from);
        let mut declared: Vec<(FileId, &ClassInfo)> = Vec::new();
        for file in [from].into_iter().chain(others) {
            if project_of(run, file) == project_of(run, from) && run.language_of(file) == run.language_of(from) {
                let classes = run.analysis(file).classes.of(model).iter();
                declared.extend(classes.filter(|class| class.extension.is_none() && run.class_name(class) == owner).map(|class| (file, class)));
            }
        }
        let [(file, class)] = declared[..] else { return Ok(false) };
        if class.kind == Some(ClassInfoKind::Interface) {
            return Ok(false);
        }
        let builds = class.methods.of(model).iter().any(|method| is_constructor(run, method, class));
        if builds && !self.inherits_library_inits(class, owner)? {
            return Ok(false);
        }
        let properties = class.properties.of(model);
        let is_property = |label: &Text| properties.iter().any(|property| Text::from(property.name) == *label);
        let fills_properties = |call: &Fit| call.labels.as_ref().is_some_and(|labels| labels.iter().all(is_property));
        if !is_said(class.extends.map(Text::from)) && !labels.iter().all(fills_properties) {
            return Ok(false);
        }
        self.change(link, |link| {
            link.target_file = file;
            link.target_symbol = owner;
        });
        self.rest_at(link, Line::of(class.line));
        Ok(true)
    }
}
