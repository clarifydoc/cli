//! What the caller of a link sees of a class: its private members, the side of the class object, and the overloads that an
//! interface declares.

use super::super::{Choice, Group, Line, LinkId, OverloadId, Picking};
use crate::basics::names::{after_last, before_last_point, last_step, without_parameters};
use crate::tables::TypeRef;
use crate::{Link, Res};
use link_api::{once_or_try, NumberMap, NumberTable, Text};
use model::{ClassInfoKind, FileId, SymbolLinkStrategy};
use std::rc::Rc;

/// What the fan-outs onto one group of an implementation say (`exposed`, `sources`).
#[derive(Default)]
struct FannedOut {
    lines: Vec<Line>,
    /// The method of an interface, by its file and symbol, and the line of it.
    from: Vec<(FileId, Text, u32)>,
}

impl Picking<'_, '_, '_> {
    /// The lines of the overloads of an implementation that an interface of the project declares, as the fan-outs of the list
    /// say when the first is asked for. None where a call through the interface may reach another one: a method of an interface
    /// for which no overload was found, a supertype outside of the project, or a superclass that declares the name itself.
    pub(super) fn exposed_lines(&self, file: FileId, symbol: Text) -> Res<Option<Rc<[Line]>>> {
        let exposed = once_or_try(&self.picks.exposed, || -> Res<_> {
            let mut fanned: NumberTable<(FileId, Text), FannedOut> = NumberTable::default();
            for link in self.links.borrow().order().to_vec() {
                let of = self.link(link);
                if of.strategy != SymbolLinkStrategy::InterfaceFanout {
                    continue;
                }
                let line = self.line_of(link);
                let group = fanned.get_or_set((of.target_file, of.target_symbol), FannedOut::default);
                group.lines.push(line);
                group.from.push((of.source_file, of.source_symbol, of.source_line));
            }
            let mut exposed: NumberMap<(FileId, Text), Option<Rc<[Line]>>> = NumberMap::default();
            for ((file, symbol), group) in fanned.rows() {
                let is_whole = self.is_declared_whole(*symbol, group)?;
                exposed.insert((*file, *symbol), is_whole.then(|| group.lines.as_slice().into()));
            }
            Ok(exposed)
        })?;
        Ok(exposed.get(&(file, symbol)).cloned().flatten())
    }

    /// Whether the fan-outs hold every method of the name that something above the class declares.
    fn is_declared_whole(&self, symbol: Text, group: &FannedOut) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let written = run.texts.get(symbol);
        let method = after_last(written, ".");
        let above = cx.type_hierarchy()?.ancestors(run, before_last_point(written));
        let Some(above) = above.filter(|above| above.closed) else { return Ok(false) };
        for name in above.names.iter().copied() {
            for file in cx.tables.class_files.of(name).iter().copied() {
                let Some(class) = cx.class_info(TypeRef { name, file }) else { continue };
                let mut own = class.methods.of(model).iter().filter(|own| run.text(own.name) == method).peekable();
                if own.peek().is_none() {
                    continue;
                }
                let of_interface = run.texts.find(&[run.texts.get(name), ".", method].concat());
                let is_linked = |line: u32| of_interface.is_some_and(|symbol| group.from.contains(&(file, symbol, line)));
                if class.kind != Some(ClassInfoKind::Interface) || !own.all(|own| is_linked(own.line)) {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    /// Whether the caller sees no private member of the target's class: it is in another file, which holds no part of the class,
    /// and in no member of it. A value reaches its function whatever the caller sees: the function was named elsewhere.
    pub(super) fn is_hidden_from(&self, of: &Link) -> bool {
        let run = self.cx.run;
        if of.source_file == of.target_file || of.strategy == SymbolLinkStrategy::ValueFlow {
            return false;
        }
        // A member may be named with its parameters (`Gate.open(Club.Ticket)`): the owner stands before its own name.
        let Some((owner, _)) = without_parameters(run.texts.get(of.target_symbol)).rsplit_once('.').filter(|(owner, _)| !owner.is_empty()) else {
            return false;
        };
        if run.texts.get(of.source_symbol).strip_prefix(owner).is_some_and(|rest| rest.starts_with('.')) {
            return false;
        }
        let classes = run.analysis(of.source_file).classes.of(run.model());
        !classes.iter().any(|class| run.texts.get(run.class_name(class)) == owner)
    }

    /// Whether the caller is a member of the class object.
    fn is_caller_on_class(&self, of: &Link) -> bool {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let Some((owner, name)) = self.cx.cut_at_last_dot(of.source_symbol) else { return false };
        let classes = run.analysis(of.source_file).classes.of(model).iter().filter(|class| run.class_name(class) == owner);
        classes
            .flat_map(|class| class.methods.of(model))
            .any(|method| Text::from(method.name) == name && method.class_level(model).is_some() && (method.line..=method.end_line).contains(&of.source_line))
    }

    /// Whether the call means the members of the class object, in a group that holds some beside those of an instance. It does
    /// where the link rests on one of them, and where the class is called by its name or by the word for the caller's own; on a
    /// value it does not. A bare call, or one on `this`, runs on the side of its caller: one on the class reaches nothing else, and
    /// one of an instance reaches the class only where its arguments choose a member of it.
    pub(super) fn is_on_class(&self, link: LinkId, list: &Group) -> Res<bool> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let is_class_level = |line: Line| self.on_line(list, line).is_some_and(|overload: OverloadId| self.overload(overload).class_level);
        // `Club().create()`, named `Club.create`, is called on the value that it makes.
        let sites = self.sites_at(of.source_file, of.source_line, of.call_name)?;
        if sites.iter().any(|site| site.call.of(model).constructed_receiver(model).is_some()) {
            return Ok(false);
        }
        if is_class_level(self.line_of(link)) {
            return Ok(true);
        }
        let receiver = run.texts.get(of.call_name).rsplit_once('.').map(|(receiver, _)| receiver);
        if let Some(receiver) = receiver.filter(|receiver| !matches!(*receiver, "this" | "self")) {
            let owner = run.texts.get(of.target_symbol).rsplit_once('.').map_or("", |(owner, _)| owner);
            return Ok(last_step(receiver) == last_step(owner) || self.is_self_receiver(of.source_file, receiver));
        }
        if self.is_caller_on_class(&of) {
            return Ok(true);
        }
        if receiver == Some("self") {
            return Ok(false);
        }
        Ok(match self.choose(list, link, false)? {
            Some(Choice::One { line, .. }) => is_class_level(line),
            Some(Choice::Tie { lines, .. }) => lines.into_iter().all(is_class_level),
            _ => false,
        })
    }
}
