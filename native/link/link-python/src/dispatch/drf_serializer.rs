//! The methods of a serializer that the library runs, which nothing in the source calls: `serializer.is_valid()` runs
//! `validate_<field>` and `validate`, `serializer.save()` runs `create` or, for a serializer that was built with an instance, `update`,
//! and a read of `.data` runs `to_representation`.

use super::drf::{is_generic_view, on_local, serializer_runs, ClassAt, ClassIndex, SerializerRun};
use link_api::{NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::{after_last, is_class_like};
use model::{said, CallInfo, Confidence, FileAnalysis, FunctionInfo, FunctionInfoLocalTypes, Str};

/// The links of `drf-serializer`.
// port: src/extractors/plugins/python/django/serializer-dispatch.ts#DrfSerializerResolver.resolve@2888ebaa1f79
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let mut links = Vec::new();
    let mut seen = NumberSet::default();
    let Some((index, sites)) = serializer_sites(cx)? else { return Ok(links) };
    for site in sites {
        serializer_runs(&index, site.serializer, site.run, &mut |file, symbol, line| {
            if seen.insert((site.source, (file, symbol))) {
                let target = Spot { file, symbol, line };
                links.push(DispatchLink { by_text: true, ..DispatchLink::between(site.source, site.call_name, target, Confidence::Inferred) });
            }
        })?;
    }
    Ok(links)
}

/// A place that runs the code of the library on a serializer of the project: a call on it, or a read of its `.data`.
struct Site<'m> {
    source: Spot,
    call_name: Text,
    serializer: ClassAt<'m>,
    run: SerializerRun,
}

/// How a serializer is built: `save()` of one without an instance creates.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Create,
    Update,
}

/// The parts of the key that the extraction gives the building of a serializer (`drf-serializer:update:data`).
// port: src/extractors/plugins/python/django/drf.ts#keyParts@4e5e5e61594f
fn key_parts<'m>(call: &CallInfo, run: &Run<'m>) -> impl Iterator<Item = &'m str> {
    let parts = call.key(run.model()).and_then(|key| run.text(key).strip_prefix("drf-serializer:"));
    parts.into_iter().flat_map(|parts| parts.split(':'))
}

// port: src/extractors/plugins/python/django/drf.ts#saveModeOf@10424fc6b51c
fn save_mode(call: &CallInfo, run: &Run) -> Option<Mode> {
    let says = |mode| key_parts(call, run).any(|part| part == mode);
    says("update").then_some(Mode::Update).or_else(|| says("create").then_some(Mode::Create))
}

// port: src/extractors/plugins/python/django/drf.ts#readsSerializerData@c653387198ff
fn reads_data(call: &CallInfo, run: &Run) -> bool {
    key_parts(call, run).any(|part| part == "data")
}

/// The local and the method of `serializer.is_valid` and `serializer.save`.
fn on_serializer(name: &str) -> Option<(&str, &str)> {
    on_local(name).filter(|(local, method)| *local != "self" && matches!(*method, "is_valid" | "save"))
}

// port: src/extractors/plugins/python/django/serializer-dispatch.ts#callsSerializer@94dc69d21b9b
fn calls_serializer(function: &FunctionInfo, run: &Run) -> bool {
    function.calls.of(run.model()).iter().any(|call| on_serializer(run.text(call.name)).is_some() || reads_data(call, run))
}

/// The places in the files, and the classes they were found with. None where no function has a call to look at.
// port: src/extractors/plugins/python/django/serializer-dispatch.ts#serializerSites@82e4554788d0
fn serializer_sites<'c, 'r, 'm>(cx: &'c DispatchCx<'r, 'm>) -> Res<Option<(ClassIndex<'c, 'r, 'm>, Vec<Site<'m>>)>> {
    let model = cx.run.model();
    let calls = |function: &&FunctionInfo| calls_serializer(function, cx.run);
    let mut found = None;
    for file in cx.files() {
        let functions = file.functions.of(model).iter().filter(calls).map(|function| (function, None));
        let methods = file
            .classes
            .of(model)
            .iter()
            .flat_map(|class| class.methods.of(model).iter().filter(calls).map(move |method| (method, Some(ClassAt { class, file }))));
        for (function, view) in functions.chain(methods) {
            if found.is_none() {
                found = Some((ClassIndex::new(cx)?, Vec::new()));
            }
            let (index, sites) = found.as_mut().expect("it was made above");
            Scan { index, file, function, view }.sites(sites)?;
        }
    }
    Ok(found)
}

/// A function that is looked at, and the class that it is a method of.
struct Scan<'e, 'c, 'r, 'm> {
    index: &'e ClassIndex<'c, 'r, 'm>,
    file: &'m FileAnalysis,
    function: &'m FunctionInfo,
    view: Option<ClassAt<'m>>,
}

impl<'m> Scan<'_, '_, '_, 'm> {
    fn sites(&self, sites: &mut Vec<Site<'m>>) -> Res<()> {
        let run = self.index.cx.run;
        let model = run.model();
        let name = Text::from(self.function.name);
        let symbol = self.view.map_or(name, |view| run.texts.member(run.class_name(view.class), name));
        for call in self.function.calls.of(model) {
            let name = run.text(call.name);
            let used = if let Some((local, method)) = on_serializer(name) {
                self.type_of(local)?.and_then(|(serializer, mode)| {
                    let run = match (method, mode) {
                        ("is_valid", _) => SerializerRun::IsValid,
                        (_, Some(Mode::Create)) => SerializerRun::Create,
                        (_, Some(Mode::Update)) => SerializerRun::Update,
                        (_, None) => return None,
                    };
                    Some((serializer, run))
                })
            } else if reads_data(call, run) {
                // `ClubSerializer(club).data`, `self.get_serializer(clubs).data`.
                self.built_by(name)?.map(|serializer| (serializer, SerializerRun::Data))
            } else {
                None
            };
            if let Some((serializer, run)) = used {
                let source = Spot { file: self.file.file_path, symbol, line: call.line };
                sites.push(Site { source, call_name: call.name.into(), serializer, run });
            }
        }
        Ok(())
    }

    fn built_by(&self, name: &str) -> Res<Option<ClassAt<'m>>> {
        if name == "self.get_serializer" {
            return self.view_serializer();
        }
        let leaf = after_last(name, ".");
        let is_serializer = is_class_like(leaf) && leaf.strip_suffix("Serializer").is_some_and(|stem| !stem.is_empty());
        if is_serializer {
            self.serializer_named(leaf)
        } else {
            Ok(None)
        }
    }

    fn serializer_named(&self, written: &str) -> Res<Option<ClassAt<'m>>> {
        let Some(class) = self.index.class_named(written, self.file)? else { return Ok(None) };
        Ok(self.index.is_serializer(class)?.then_some(class))
    }

    /// The serializer of the view that has the function.
    fn view_serializer(&self) -> Res<Option<ClassAt<'m>>> {
        let Some(view) = self.view else { return Ok(None) };
        let chain = self.index.chain_of(view)?;
        if chain.external.iter().any(|base| is_generic_view(self.index.cx.run.texts.get(*base))) {
            return self.index.view_serializer(&chain);
        }
        Ok(None)
    }

    /// The way in which the function builds its serializer, where all of its calls that do say the same.
    fn mode_of(&self, builds: impl Fn(&str) -> bool) -> Option<Mode> {
        let run = self.index.cx.run;
        let mut modes = self.function.calls.of(run.model()).iter().filter(|call| builds(run.text(call.name))).map(|call| save_mode(call, run));
        let first = modes.next()?;
        first.filter(|_| modes.all(|mode| mode == first))
    }

    /// The serializer that a local holds: what it was built as, or what the library hands to `perform_create` and
    /// `perform_update`. A local that is built in two ways has none.
    fn type_of(&self, local: &str) -> Res<Option<(ClassAt<'m>, Option<Mode>)>> {
        let run = self.index.cx.run;
        let model = run.model();
        let mut types = self.function.local_types.unwrap_or_default().of(model).iter().filter(|held| run.text(held.name) == local);
        if let Some(first) = types.next() {
            let kind = |held: &FunctionInfoLocalTypes| said(Some(held.r#type)).or(said(held.from)).unwrap_or(Str::EMPTY);
            if types.any(|held| kind(held) != kind(first)) {
                return Ok(None);
            }
            if let Some(written) = said(Some(first.r#type)).map(|written| run.text(written)) {
                let builds = |name: &str| name.strip_suffix(written).is_some_and(|before| before.is_empty() || before.ends_with('.'));
                return Ok(self.serializer_named(written)?.map(|serializer| (serializer, self.mode_of(builds))));
            }
            if first.from.is_some_and(|from| run.text(from) == "self.get_serializer()") {
                return Ok(self.view_serializer()?.map(|serializer| (serializer, self.mode_of(|name| name == "self.get_serializer"))));
            }
            return Ok(None);
        }
        let mode = match run.text(self.function.name) {
            "perform_create" => Mode::Create,
            "perform_update" => Mode::Update,
            _ => return Ok(None),
        };
        let given = self.function.params.of(model).iter().map(|param| run.text(param.name)).find(|name| *name != "self");
        if given != Some(local) {
            return Ok(None);
        }
        Ok(self.view_serializer()?.map(|serializer| (serializer, Some(mode))))
    }
}
