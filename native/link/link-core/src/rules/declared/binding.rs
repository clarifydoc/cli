//! What a container gives for a type, by its registrations.

use crate::classes::declaration::declared_supertypes;
use crate::languages::same_type_space;
use crate::tables::{bare_supertype_name, InFile, IndexedBinding};
use crate::visible::packages::project_of;
use crate::{Cx, Point, Res, TypeRef};
use link_api::{NumberMap, Text};
use link_shared::{dir_with_slash, only};
use model::{ClassInfoKind, DiBinding, FileId, FunctionInfo};
use std::collections::VecDeque;

/// How many registrations are followed from one alias to the next.
const MOST_HOPS: usize = 4;

/// What a registration is looked up by, which each alias changes.
struct Looked {
    service: Text,
    /// The service is the token of the point and not its type.
    by_token: bool,
    member: Text,
    consumer: Text,
    file: Option<FileId>,
}

impl<'r, 'm> Cx<'r, 'm> {
    fn registered(self, one: &IndexedBinding) -> &'m DiBinding {
        one.binding.of(self.run.model())
    }

    /// The class that a container gives for the point, where its registrations decide it. Production code sees none of a
    /// test's; one for the class that asks comes before a general one, and those of the caller's own sub-project before the
    /// others. What is left must name one class, or one as the primary, or one by the name of the member. Two registrations
    /// that hold together decide nothing.
    // port: src/core/symbol-linker.ts#boundImplementation@c3de7dc25586
    pub(super) fn bound_implementation(self, from: FileId, point: &Point) -> Res<Option<TypeRef>> {
        let (run, bindings) = (self.run, &self.tables.bindings);
        if bindings.rows().is_empty() || point.container == Some(false) {
            return Ok(None);
        }
        let is_test = self.is_test_file(from);
        // A registration knows a type by its bare name. One with a twin asks for that name, and takes what implements the twin.
        let plain = self.plain(point.type_name);
        let twin = self.tables.arity_twins.has(plain);
        let asked = if twin { plain } else { point.type_name };
        let qualifier = point.qualifier.filter(|qualifier| *qualifier != Text::EMPTY);
        let service = qualifier.filter(|qualifier| bindings.get(*qualifier).is_some()).unwrap_or(asked);
        if service == Text::EMPTY {
            return Ok(None);
        }
        let by_token = service != asked;
        let file = if by_token { None } else { point.type_file };
        let mut looked = Looked { service, by_token, member: point.member, consumer: point.consumer, file };
        let project = project_of(run, from);
        for hop in 0..MOST_HOPS {
            let all = bindings.get(looked.service).map_or(&[][..], Vec::as_slice);
            let seen = all.iter().filter(|one| (is_test || !one.is_test) && same_type_space(run, from, one.file));
            let mut fitting: Vec<IndexedBinding> = seen.copied().collect();
            if !looked.by_token {
                fitting.retain(|one| match qualifier.filter(|_| hop == 0) {
                    Some(qualifier) => self.registered(one).qualifier.is_some_and(|own| own == qualifier),
                    None => self.registered(one).keyed_only != Some(true),
                });
                if let Some(want) = looked.file {
                    fitting = self.registering(looked.service, fitting, want, twin.then_some(plain))?;
                    if twin && hop == 0 {
                        fitting = self.of_the_twin(fitting, plain, TypeRef { name: point.type_name, file: want })?;
                    }
                }
            }
            let consumer_of = |one: &IndexedBinding| self.registered(one).consumer.map(Text::from).filter(|consumer| *consumer != Text::EMPTY);
            let for_consumer = fitting.iter().any(|one| consumer_of(one) == Some(looked.consumer));
            fitting.retain(|one| consumer_of(one) == for_consumer.then_some(looked.consumer));
            // No container gives a class itself: what such a class holds of its own service is made in some other way.
            if looked.consumer != Text::EMPTY {
                for one in fitting.iter().filter(|one| self.registered(one).implementation == looked.consumer) {
                    if self.implementation_file(one)? == Some(from) {
                        return Ok(None);
                    }
                }
            }
            if fitting.iter().any(|one| project_of(run, one.file) == project) {
                fitting.retain(|one| project_of(run, one.file) == project);
            }
            let Some(chosen) = self.decide_binding(fitting, looked.member, is_test)? else { return Ok(None) };
            let mut name = Text::from(self.registered(&chosen).implementation);
            let mut file = match self.implementation_file(&chosen)? {
                Some(file) => Some(file),
                None => self.locate_class(name, from, project)?,
            };
            let is_bound = bindings.get(name).is_some();
            if file.is_none() && !is_bound {
                if let Some(built) = self.built_by_provider(name, chosen.file)? {
                    (name, file) = (built.name, Some(built.file));
                }
            }
            let class = file.map(|file| TypeRef { name, file });
            let is_class = class.is_some_and(|class| self.class_info(class).and_then(|class| class.kind) != Some(ClassInfoKind::Interface));
            // Another name of a service that is registered too is followed.
            if is_class || name == looked.service || !is_bound {
                return Ok(class);
            }
            looked = Looked { service: name, by_token: false, member: Text::EMPTY, consumer: Text::EMPTY, file };
        }
        Ok(None)
    }

    /// Those of `service` that register the type of the file `want`: the name leads there from where it is registered. One for
    /// all interfaces of its class states none of them, so the name is that of the row.
    fn registering(self, service: Text, all: Vec<IndexedBinding>, want: FileId, twin: Option<Text>) -> Res<Vec<IndexedBinding>> {
        let mut kept = Vec::with_capacity(all.len());
        for one in all {
            let at = self.type_file_for(service, one.file, project_of(self.run, one.file), service)?;
            let of_twin = |at: FileId| twin.is_some_and(|name| self.tables.arity_twins.together(name, at, want));
            if at.is_some_and(|at| at == want || of_twin(at)) {
                kept.push(one);
            }
        }
        Ok(kept)
    }

    /// Those whose class is of this very twin (`Add<IStore<Club>, ClubStore>()` beside `Add<IStore, PlainStore>()`): what is of
    /// it by its own supertypes before what is one through a class that is called like the twin.
    fn of_the_twin(self, all: Vec<IndexedBinding>, plain: Text, twin: TypeRef) -> Res<Vec<IndexedBinding>> {
        for through in [false, true] {
            let mut of_twin = Vec::new();
            for one in &all {
                let name = Text::from(self.registered(one).implementation);
                let file = if name == plain { None } else { self.implementation_file(one)? };
                if let Some(file) = file {
                    if self.is_of_twin(TypeRef { name, file }, twin, through)? {
                        of_twin.push(*one);
                    }
                }
            }
            if through || !of_twin.is_empty() {
                return Ok(of_twin);
            }
        }
        Ok(Vec::new())
    }

    /// Whether the class is of the twin through the supertypes that it and its bases write. With `through` a class that is
    /// called like the twin is no end of the way.
    // port: src/core/symbol-linker.ts#isOfTwin@9fe1b765481d
    fn is_of_twin(self, class: TypeRef, twin: TypeRef, through: bool) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let plain = self.plain(twin.name);
        let mut seen = NumberMap::default();
        let mut queue = VecDeque::from([class]);
        while let Some(at) = queue.pop_front() {
            if at == twin {
                return Ok(true);
            }
            if seen.contains_key(&at) || !through && self.plain(at.name) == plain {
                continue;
            }
            seen.insert(at, ());
            let Some(id) = self.class_of(at) else { continue };
            let own = id.of(model);
            for written in declared_supertypes(run, own, run.analysis(at.file)) {
                let written = run.texts.get(written);
                let bare = bare_supertype_name(written);
                if bare.is_empty() {
                    continue;
                }
                let Some(file) = self.file_of_supertype(written, at.file, Some(id), None)? else { continue };
                let name = run.texts.keep(bare);
                let of_count = self.arity_twin(at.file, Some(own.line), Some(written), file, name);
                queue.push_back(of_count.unwrap_or(TypeRef { name, file }));
            }
        }
        Ok(false)
    }

    /// The class of what the registered function builds. One that returns an interface decides nothing.
    fn built_by_provider(self, name: Text, near: FileId) -> Res<Option<TypeRef>> {
        let project = project_of(self.run, near);
        let Some(name) = self.provider_return_type(name, near, project).and_then(Text::said) else { return Ok(None) };
        let class = self.locate_class(name, near, project)?.map(|file| TypeRef { name, file });
        let is_interface = |class: &TypeRef| self.class_info(*class).is_some_and(|class| class.kind == Some(ClassInfoKind::Interface));
        Ok(class.filter(|class| !is_interface(class)))
    }

    /// The class that the only function of the name returns: the only one in the folder of the registration or, where that has
    /// none, in its sub-project.
    // port: src/core/symbol-linker.ts#providerReturnType@7065a77d363c
    fn provider_return_type(self, name: Text, near: FileId, project: Text) -> Option<Text> {
        let run = self.run;
        let all = self.functions_of_all_files().get(&name)?;
        let folder = dir_with_slash(run.path(near));
        let in_folder = all.iter().filter(|(file, _)| dir_with_slash(run.path(*file)) == folder);
        let mut pool: Vec<_> = in_folder.collect();
        if pool.is_empty() {
            pool = all.iter().filter(|(file, _)| project_of(run, *file) == project).collect();
        }
        let (file, function) = only(pool)?;
        let returned = function.of(run.model()).return_type.map(|written| run.text(written));
        self.receiver_type_name(returned, run.language_of(*file), false)
    }

    // port: src/core/symbol-linker.ts#buildFunctionsByName@a5666bb8360a
    fn functions_of_all_files(self) -> &'r NumberMap<Text, Vec<InFile<FunctionInfo>>> {
        self.caches.rules.declared.functions_by_name.get_or_init(|| {
            let mut by_name: NumberMap<Text, Vec<InFile<FunctionInfo>>> = NumberMap::default();
            for file in self.run.files() {
                for id in file.functions.ids() {
                    by_name.entry(id.of(self.run.model()).name.into()).or_default().push((file.file_path, id));
                }
            }
            by_name
        })
    }

    /// The file of the class that is registered, as the registering file sees it. Two classes of one name are two.
    fn implementation_file(self, one: &IndexedBinding) -> Res<Option<FileId>> {
        self.locate_class(self.registered(one).implementation.into(), one.file, project_of(self.run, one.file))
    }

    /// The one registration that holds, or none where they disagree. A default yields to a real one, and one under a
    /// condition to one without.
    // port: src/core/symbol-linker.ts#decideBinding@c2fec2f6fec5
    fn decide_binding(self, mut all: Vec<IndexedBinding>, member: Text, is_test: bool) -> Res<Option<IndexedBinding>> {
        let of = |one: &IndexedBinding| self.registered(one);
        if all.iter().any(|one| of(one).if_absent != Some(true)) {
            all.retain(|one| of(one).if_absent != Some(true));
        }
        if !is_test && all.iter().any(|one| of(one).conditional.is_none()) {
            all.retain(|one| of(one).conditional.is_none() || of(one).primary == Some(true));
        }
        if let Some(one) = self.agreed(all.iter())? {
            return Ok(Some(one));
        }
        if let Some(one) = self.agreed(all.iter().filter(|one| of(one).primary == Some(true)))? {
            return Ok(Some(one));
        }
        if member == Text::EMPTY {
            return Ok(None);
        }
        let by_name = |one: &&IndexedBinding| of(one).matches_member_name == Some(true) && of(one).qualifier.is_some_and(|own| own == member);
        self.agreed(all.iter().filter(by_name))
    }

    /// The first of them where all name the same definition of a class.
    fn agreed<'b>(self, mut all: impl Iterator<Item = &'b IndexedBinding>) -> Res<Option<IndexedBinding>> {
        let Some(first) = all.next() else { return Ok(None) };
        let mut key = None;
        for one in all {
            let known = match key {
                Some(known) => known,
                None => self.implementation_file(first)?,
            };
            key = Some(known);
            if self.registered(one).implementation != self.registered(first).implementation || self.implementation_file(one)? != known {
                return Ok(None);
            }
        }
        Ok(Some(*first))
    }
}
