use super::requirement::states_parameters_of;
use crate::classes::Hit;
use crate::tables::InterfaceId;
use crate::tail::{MethodRef, Tail};
use crate::visible::packages::project_of;
use crate::{Cx, Res, TypeRef};
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use link_shared::only;
use link_shared::written::is_capitalized;
use model::{FileId, FunctionInfo, Id};

/// The anonymous instances of a project (`new Ledger { def total() … }`), as the links onto their members need them.
#[derive(Clone, Default)]
pub struct Instances {
    /// The one body that a method of an interface has: a member of the only instance, where no class implements the interface.
    pub lone_body: NumberTable<MethodRef, LoneBody>,
    /// Every member of an instance.
    pub members: NumberTable<MethodRef, ()>,
}

/// The body of a requirement that has one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LoneBody {
    pub file: FileId,
    pub symbol: Text,
    pub member: Id<FunctionInfo>,
    /// A test builds or implements the interface too: what the call of a test runs is open.
    pub test_has_own: bool,
}

/// One instance: where it is built, the class that its members are read into, and those members.
struct Instance {
    file: FileId,
    class: Text,
    members: Vec<Id<FunctionInfo>>,
}

/// The instances of the project, and by the type that they are built from the places they have among those.
#[derive(Default)]
struct Built {
    all: Vec<Instance>,
    from: NumberMap<TypeRef, Vec<usize>>,
}

/// Fills [`Tail::instances`], and adds the links from the methods of the interfaces to the members that answer them to
/// [`Tail::fanout`], behind those of the classes. An instance answers an interface that it is built from, or one that this
/// one extends, as a class that implements it does. Where either side declares the name more than once, a member answers the
/// requirement whose parameters it states. An instance of a test answers no interface of other code.
// port: src/core/symbol-linker.ts#anonymousInstances@27f23a222ec5
pub(in crate::tail) fn anonymous_instances(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let built = cx.instances_built(&mut tail.instances.members)?;
    if built.all.is_empty() {
        return Ok(());
    }
    for (_, id) in cx.tables.interfaces.rows() {
        fan_out(tail, *id, &built)?;
    }
    Ok(())
}

/// The links from the methods of one interface to the members of the instances that answer it.
fn fan_out(tail: &mut Tail, id: InterfaceId, built: &Built) -> Res<()> {
    let cx = tail.cx;
    let (run, model, interfaces) = (cx.run, cx.run.model(), &cx.tables.interfaces);
    let (interface, family) = (interfaces.at(id), cx.interface_family(id));
    let type_of = |one: &InterfaceId| TypeRef { name: interfaces.at(*one).name, file: interfaces.at(*one).file };
    let mut seen = NumberSet::default();
    let of_family: Vec<usize> = family.iter().filter_map(|one| built.from.get(&type_of(one))).flatten().copied().filter(|one| seen.insert(*one)).collect();
    let Some(declaration) = interface.declaration.filter(|_| !of_family.is_empty()) else { return Ok(()) };
    let counts = |file: FileId| cx.is_test_support(interface.file) || !cx.is_test_support(file);
    let answering: Vec<&Instance> = of_family.iter().map(|at| &built.all[*at]).filter(|one| counts(one.file)).collect();
    let mut classes = family.iter().flat_map(|one| &interfaces.at(*one).impls).peekable();
    let test_has_own = answering.len() < of_family.len() || classes.peek().is_some();
    let is_alone = only(&answering).is_some() && !classes.any(|class| counts(class.file));
    for Instance { file, class, members } in answering {
        for member in members {
            let own = member.of(model);
            let is_named = |other: &Id<FunctionInfo>| other.of(model).name == own.name;
            let named: Vec<_> = declaration.of(model).methods.ids().filter(|other| is_named(other) && other.of(model).local_to(model).is_none()).collect();
            let is_overloaded = named.len() > 1 || members.iter().any(|other| other != member && is_named(other));
            let name = Text::from(own.name);
            let (requirement_symbol, symbol) = (run.texts.member(interface.name, name), run.texts.member(*class, name));
            for requirement in named {
                let asked = requirement.of(model);
                if is_overloaded && !states_parameters_of(run, asked, own, cx.same_of(*file)?) {
                    continue;
                }
                let from = Hit { file: interface.file, symbol: requirement_symbol, line: asked.line };
                let mut link = cx.fanout_link(from, name, Hit { file: *file, symbol, line: own.line }.into());
                link.declared = true;
                let link = tail.links.keep(link, None);
                tail.fanout.push(link);
                // A requirement that calls something has a body of its own, which a call may run too.
                if is_alone && asked.calls.is_empty() {
                    tail.instances.lone_body.set(from, LoneBody { file: *file, symbol, member: *member, test_has_own });
                }
            }
        }
    }
    Ok(())
}

impl Cx<'_, '_> {
    /// The instances that the files build, and into `members` each member of one.
    fn instances_built(self, members: &mut NumberTable<MethodRef, ()>) -> Res<Built> {
        let (run, model) = (self.run, self.run.model());
        let mut built = Built::default();
        for analysis in run.files() {
            let file = analysis.file_path;
            let mut in_file: NumberMap<(Text, u32, u32), usize> = NumberMap::default();
            for class in analysis.classes.of(model) {
                let name = run.class_name(class);
                for id in class.methods.ids() {
                    let member = id.of(model);
                    let (Some(from), Some(place)) = (member.instance_of(model), member.local_to(model)) else { continue };
                    members.set(Hit { file, symbol: run.texts.member(name, member.name), line: member.line }, ());
                    let place = place.of(model);
                    if let Some(known) = in_file.get(&(name, place.line, place.column)) {
                        built.all[*known].members.push(id);
                        continue;
                    }
                    let at = built.all.len();
                    in_file.insert((name, place.line, place.column), at);
                    built.all.push(Instance { file, class: name, members: vec![id] });
                    for written in from.of(model) {
                        if let Some(of) = self.instance_type(file, run.text(*written))? {
                            built.from.entry(of).or_default().push(at);
                        }
                    }
                }
            }
        }
        Ok(built)
    }

    /// The type of the project that an instance is built from, as the source writes it: through a package
    /// (`new org.track.Relay { … }`) or a type (`new Track.Relay { … }`) the class that is declared there or none, and never a
    /// namesake.
    // port: src/core/symbol-linker.ts#instanceType@9dac1ba154a7
    fn instance_type(self, near: FileId, written: &str) -> Res<Option<TypeRef>> {
        let (run, texts) = (self.run, &self.run.texts);
        let path: Vec<Text> = written.split('.').map(|part| texts.keep(part)).collect();
        let project = || project_of(run, near);
        let [head, .., name] = path[..] else {
            return Ok(self.locate_class(path[0], near, project())?.map(|file| TypeRef { name: path[0], file }));
        };
        let file = if is_capitalized(texts.get(head)) {
            self.locate_class(head, near, project())?
        } else {
            self.package_path_owner(near, &path).map(|owner| owner.file)
        };
        Ok(file.map(|file| TypeRef { name, file }).filter(|class| self.class_of(*class).is_some()))
    }
}
