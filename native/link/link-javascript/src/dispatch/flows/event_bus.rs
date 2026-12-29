//! `event-bus`: an emit on a bus of the whole app (`emitter.emit(CLUB_SAVED, club)`) runs what listens to the same event of the
//! same bus. Bus and event are names of a module, followed through the imports of both sides. A hook of the project that
//! listens with its own parameters (`useBusListener(CLUB_SAVED, loadClubs)`) makes its caller's function the listener.

use super::typed_values::own_name;
use super::Spans;
use crate::dispatch::targets::{innermost_at, Span};
use link_api::{never, NotAnswered, NumberMap, NumberSet, PerFile, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::is_test_or_story;
use link_shared::written::first_part;
use model::{said, BusEventSiteKind, Confidence, FileAnalysis, FileId, ImportInfo, Str};

/// To how many listeners one emit is linked.
const MAX_LISTENERS: usize = 8;

/// How many apps can be told apart; with more of them every two files count as one page.
const MAX_APPS: usize = 30;

/// A name that a module has: that of its own, or of the module that it is imported from.
type Named = (FileId, Text);

/// What is emitted: a text that is written there, or a constant.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Event {
    Literal(Str),
    Constant(Named),
}

/// A function that listens with its own parameters, and which of them are the event and the handler.
#[derive(Clone, Copy)]
struct Wrapper {
    bus: Named,
    event: usize,
    handler: usize,
}

/// The functions that listen to an event of a bus.
#[derive(Default)]
struct Listeners(NumberMap<(Named, Event), Vec<Listener>>);

struct Listener {
    file: FileId,
    span: Span,
    is_test: bool,
}

/// The links of `event-bus`.
// port: src/extractors/plugins/javascript/bus-events.ts#JsEventBusResolver.resolve@b90626c73111
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let sites_of = |file: &FileAnalysis| file.bus_events(model).unwrap_or_default().of(model);
    let mut wrappers: NumberMap<Named, Wrapper> = NumberMap::default();
    for file in cx.files() {
        for site in sites_of(file).iter().filter(|site| site.kind == BusEventSiteKind::Listen) {
            let parameter = |of: Option<Str>| run.text(of?).strip_prefix('#');
            let (Some(within), Some(event), Some(handler)) = (said(site.within), parameter(site.event), parameter(site.handler)) else { continue };
            let Some(bus) = named(cx, file, site.bus)? else { continue };
            let (event, handler) = (event.parse(), handler.parse());
            never!(event.is_err() || handler.is_err(), "extractors/plugins/javascript/bus-events", 238);
            if let (Ok(event), Ok(handler)) = (event, handler) {
                wrappers.insert((file.file_path, within.into()), Wrapper { bus, event, handler });
            }
        }
    }
    let mut listeners = Listeners::default();
    for file in cx.files() {
        for site in sites_of(file) {
            match site.kind {
                BusEventSiteKind::Listen => listeners.add(cx, file, named(cx, file, site.bus)?, site.event, site.handler)?,
                BusEventSiteKind::Call if !wrappers.is_empty() => {
                    let Some(import) = import_of(cx, file, site.bus.into()) else { continue };
                    let Some(module) = cx.resolve_target(run.text(import.source), file.file_path)? else { continue };
                    let Some(wrapper) = wrappers.get(&(module, own_name(run, import, site.bus.into()))) else { continue };
                    let args = site.args.unwrap_or_default().of(model);
                    listeners.add(cx, file, Some(wrapper.bus), args.get(wrapper.event).copied(), args.get(wrapper.handler).copied())?;
                }
                _ => {}
            }
        }
    }
    let mut links = Vec::new();
    if listeners.0.is_empty() {
        return Ok(links);
    }
    let pages = Pages::of(cx)?;
    let spans = Spans::of(cx);
    let mut seen: NumberSet<(FileId, Text, FileId, Text)> = NumberSet::default();
    for file in cx.files() {
        let mut is_test = None;
        for site in sites_of(file).iter().filter(|site| site.kind == BusEventSiteKind::Emit) {
            let (bus, event) = (named(cx, file, site.bus)?, event_of(cx, file, site.event)?);
            let (Some(bus), Some(event)) = (bus, event) else { continue };
            let Some(from) = innermost_at(spans.in_file(run, file.file_path), site.line) else { continue };
            let Some(listening) = listeners.0.get(&(bus, event)) else { continue };
            let is_test = *is_test.get_or_insert_with(|| is_test_or_story(run.path(file.file_path), file.language, run));
            for listener in listening.iter().filter(|listener| is_test || !listener.is_test).take(MAX_LISTENERS) {
                let is_same = listener.file == file.file_path && listener.span.symbol == from.symbol;
                if is_same || !pages.share(file.file_path, listener.file) {
                    continue;
                }
                if seen.insert((file.file_path, from.symbol, listener.file, listener.span.symbol)) {
                    let source = Spot { line: site.line, ..from.at(file.file_path) };
                    let call_name = run.texts.keep(&[run.text(site.bus), ".emit"].concat());
                    links.push(DispatchLink::between(source, call_name, listener.span.at(listener.file), Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}

/// The first import of a file that brings the name as a value.
fn import_of<'m>(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, name: Text) -> Option<&'m ImportInfo> {
    let mut imports = file.imports.of(cx.run.model()).iter();
    imports.find(|import| cx.run.specifiers(import).has(name) && !import.is_type)
}

/// What a name of a module stands for, members of it included (`LEAGUE_EVENTS.CLUB_SAVED`). None where its import leads to no
/// file. The star of `import * as events` is no part of the name.
fn named<'m>(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, name: Str) -> Result<Option<Named>, NotAnswered> {
    let run = cx.run;
    let written = run.text(name);
    let head = first_part(written, '.');
    let import = run.texts.find(head).and_then(|head| Some((head, import_of(cx, file, head)?)));
    let Some((name_of_head, import)) = import else { return Ok(Some((file.file_path, name.into()))) };
    let module = cx.resolve_target(run.text(import.source), file.file_path)?;
    Ok(module.filter(|module| cx.sees(*module)).map(|module| {
        let rest = &written[head.len()..];
        let name = match import.is_namespace {
            true => run.texts.keep(rest.strip_prefix('.').unwrap_or(rest)),
            false => run.texts.keep(&[run.texts.get(own_name(run, import, name_of_head)), rest].concat()),
        };
        (module, name)
    }))
}

/// The event of a site. None for a parameter of the function around it. A site that states none has the empty name of its
/// file, so two of them in one file still meet.
fn event_of<'m>(cx: &DispatchCx<'_, 'm>, file: &'m FileAnalysis, written: Option<Str>) -> Result<Option<Event>, NotAnswered> {
    let written = written.unwrap_or(Str::EMPTY);
    match cx.run.text(written).bytes().next() {
        Some(b'\'') => Ok(Some(Event::Literal(written))),
        Some(b'#') => Ok(None),
        _ => Ok(named(cx, file, written)?.map(Event::Constant)),
    }
}

impl Listeners {
    /// Adds the function of the file that the handler names (`loadClubs`, `this.loadClubs`), once for each event.
    fn add<'m>(
        &mut self,
        cx: &DispatchCx<'_, 'm>,
        file: &'m FileAnalysis,
        bus: Option<Named>,
        event: Option<Str>,
        handler: Option<Str>,
    ) -> Result<(), NotAnswered> {
        let run = cx.run;
        let event = event_of(cx, file, event)?;
        let handler = said(handler).map(|handler| run.text(handler)).filter(|handler| !handler.starts_with('#'));
        let (Some(bus), Some(event), Some(handler)) = (bus, event, handler) else { return Ok(()) };
        let name = handler.strip_prefix("this.").unwrap_or(handler);
        let is_meant = |symbol: &str| symbol.strip_suffix(name).is_some_and(|before| before.is_empty() || before.ends_with('.'));
        let spans = Spans::of(cx);
        let Some(span) = spans.in_file(run, file.file_path).iter().find(|span| is_meant(run.texts.get(span.symbol))) else { return Ok(()) };
        let known = self.0.entry((bus, event)).or_default();
        if !known.iter().any(|listener| (listener.file, listener.span.symbol) == (file.file_path, span.symbol)) {
            let is_test = is_test_or_story(run.path(file.file_path), file.language, run);
            known.push(Listener { file: file.file_path, span: *span, is_test });
        }
        Ok(())
    }
}

/// Which apps reach a file by their imports: a bus that two apps import is one in each of them, and an emit of the one never
/// comes to the other.
struct Pages(NumberMap<FileId, u32>);

impl Pages {
    // port: src/extractors/plugins/javascript/bus-events.ts#sharedBundle@a009711f134a
    fn of(cx: &DispatchCx) -> Result<Self, NotAnswered> {
        let (run, model) = (cx.run, cx.run.model());
        let mut reached: NumberMap<FileId, u32> = NumberMap::default();
        let apps: Vec<FileId> = cx.files().filter(|file| file.app_mount(model).is_some()).map(|file| file.file_path).collect();
        if !(2..=MAX_APPS).contains(&apps.len()) {
            return Ok(Pages(reached));
        }
        let imported: PerFile<Vec<FileId>> = PerFile::default();
        for (place, app) in apps.into_iter().enumerate() {
            let bit = 1 << place;
            let mut open = vec![app];
            while let Some(file) = open.pop() {
                let apps = reached.entry(file).or_default();
                if *apps & bit != 0 {
                    continue;
                }
                *apps |= bit;
                let modules = imported.of_or_try(run, file, || {
                    let imports = run.imports_of(file).iter();
                    let modules = imports.map(|import| cx.resolve_target(run.text(import.source), file)).filter_map(Result::transpose);
                    modules.filter(|module| !matches!(module, Ok(module) if !cx.sees(*module))).collect::<Result<Vec<_>, _>>()
                })?;
                open.extend(modules);
            }
        }
        Ok(Pages(reached))
    }

    /// Whether two files can run in one page: some app reaches both, or one of them is reached by none.
    fn share(&self, one: FileId, other: FileId) -> bool {
        match (self.0.get(&one), self.0.get(&other)) {
            (Some(one), Some(other)) => one & other != 0,
            _ => true,
        }
    }
}
