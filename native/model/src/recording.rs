//! A run of the symbol linker and of the steps after it written down, read and written again: what went in, what came out,
//! and the links after each step. A recording is a folder; `src/core/linker-recording.ts` writes it and says which files lie in it.
//!
//! It is the one JSON that holds what only a run knows ([`SymbolLink::handed`]). That is read here and nowhere else, so
//! that such a number in an output is still a field the types do not state.
//!
//! What is not in the format is an error that names the file, its line and the field: a file or a field too many or too few,
//! half a character, a place no call has, a number no need has.

use crate::*;
use std::fmt;
use std::fs::File;
use std::io::{BufRead, BufReader, BufWriter, Write as _};
use std::path::{Path, PathBuf};

/// The version of the format this reader knows.
const FORMAT: u32 = 1;
/// The files with one value, beside the [`input_files`].
const VALUES: [&str; 4] = ["meta.json", "plugin-facts.json", "output.json", "state.json"];
/// What nothing here reads: how long the run took, and its indexes as text, which help to look into a difference.
const UNREAD: [&str; 2] = ["times.json", "tables"];
const TABLES: &str = "tables/";
/// The lists: these, and the links after each step.
const LISTS: [&str; 4] = [ANALYSES, RUNS, PENDING, DISPATCH];
const ANALYSES: &str = "analyses";
const RUNS: &str = "runs";
const PENDING: &str = "pending-links";
const DISPATCH: &str = "dispatch-links";
const AFTER_STEP: &str = "links-";
/// The list [`RecordingMeta::fanouts`] is about.
const FANOUTS: &str = "links-08-fanouts";
/// The first step after the linker. What the linker's own steps leave comes with the call of each link.
const CHAIN: &str = "14";
/// The fields of [`LinkerInput`] with no file of their own: they are in `meta.json`, and the analyses are a list.
const ELSEWHERE: [&str; 4] = [ANALYSES, "testDirectories", "wants", "loopOrder"];

crate::records! { [S: HasModel] S;
    RecordingMeta {
        required {
            format: u32 = "format",
            engine: Str = "engine",
            languages: List<Str> = "languages",
            test_directories: Opaque = "testDirectories",
            wants: Opaque = "wants",
            lines: Opaque = "lines",
            runs: Opaque = "runs",
            fanouts: u32 = "fanouts",
            within: Opaque = "within",
        }
        optional {
            loop_order: Opaque = "loopOrder",
        }
    }
    RecordedState {
        required {
            settled_twins: Opaque = "settledTwins",
            lone_body: Opaque = "loneBody",
            members: List<Str> = "members",
            overloaded: List<u32> = "overloaded",
            dropped_routes: Opaque = "droppedRoutes",
        }
        optional {
            attribute_writes: List<AttributeWriteSite> = "attributeWrites",
        }
    }
    RecordedLoneBody {
        required {
            file: FileId = "file",
            symbol: Str = "symbol",
            member: CallerPlace = "member",
            test_has_own: bool = "testHasOwn",
        }
    }
    RecordedRun {
        required {
            n: u32 = "n",
            file: FileId = "file",
            symbol: Str = "symbol",
            link: Option<Id<SymbolLink>> = "link",
        }
        optional {
            at: CallPlace = "at",
            call: Id<CallInfo> = "call",
            reference: True = "reference",
            tail: Str = "tail",
            written: FileId = "written",
            resolving: List<Str> = "resolving",
            extra: u32 = "extra",
        }
    }
}

crate::tuples! { [S: HasModel] S;
    RecordedLoneMethod {
        required {
            method: Str = "0",
            body: RecordedLoneBody = "1",
        }
    }
}

/// Why a recording could not be read or written: the file, the line of it, and what is wrong there.
#[derive(Debug)]
pub struct Broken {
    file: String,
    line: Option<usize>,
    why: String,
}

impl fmt::Display for Broken {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.file)?;
        if let Some(line) = self.line {
            write!(f, ":{line}")?;
        }
        write!(f, ": {}", self.why)
    }
}

impl std::error::Error for Broken {}

type Whole<T> = Result<T, Broken>;

fn broken(file: &str, why: impl fmt::Display) -> Broken {
    Broken { file: file.to_string(), line: None, why: why.to_string() }
}

/// Where what makes calls lies in the analyses: `12.functions.3`, counted from 0.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct CallerPlace {
    /// The place of the file in [`LinkerInput::analyses`].
    pub file: u32,
    pub of: Caller,
}

/// What of a file makes calls.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Caller {
    Function(u32),
    Method { class: u32, method: u32 },
    Route(u32),
    DataSource(u32),
}

/// Where a call lies in the analyses: `12.functions.3.calls.4`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct CallPlace {
    pub caller: CallerPlace,
    pub call: u32,
}

impl CallerPlace {
    fn parse(text: &str) -> Option<CallerPlace> {
        let number = |text: &str| text.parse::<u32>().ok();
        let parts: Vec<&str> = text.split('.').collect();
        let (file, of) = match parts[..] {
            [file, "functions", at] => (file, Caller::Function(number(at)?)),
            [file, "classes", class, "methods", method] => (file, Caller::Method { class: number(class)?, method: number(method)? }),
            [file, "routes", at] => (file, Caller::Route(number(at)?)),
            [file, "dataSources", at] => (file, Caller::DataSource(number(at)?)),
            _ => return None,
        };
        Some(CallerPlace { file: number(file)?, of })
    }

    /// The calls it makes, if the analyses have such a place.
    pub fn calls<S: HasModel>(self, input: &LinkerInput, store: &S) -> Option<List<CallInfo>> {
        let file = input.analyses.of(store).get(self.file as usize)?;
        Some(match self.of {
            Caller::Function(at) => file.functions.of(store).get(at as usize)?.calls,
            Caller::Method { class, method } => file.classes.of(store).get(class as usize)?.methods.of(store).get(method as usize)?.calls,
            Caller::Route(at) => file.routes.of(store).get(at as usize)?.calls,
            Caller::DataSource(at) => file.data_sources.of(store).get(at as usize)?.calls,
        })
    }
}

impl CallPlace {
    fn parse(text: &str) -> Option<CallPlace> {
        let (caller, call) = text.rsplit_once(".calls.")?;
        Some(CallPlace { caller: CallerPlace::parse(caller)?, call: call.parse().ok()? })
    }

    /// The call there, if the analyses have one.
    pub fn call<S: HasModel>(self, input: &LinkerInput, store: &S) -> Option<Id<CallInfo>> {
        self.caller.calls(input, store)?.id(self.call)
    }
}

impl fmt::Display for CallerPlace {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        let file = self.file;
        match self.of {
            Caller::Function(at) => write!(f, "{file}.functions.{at}"),
            Caller::Method { class, method } => write!(f, "{file}.classes.{class}.methods.{method}"),
            Caller::Route(at) => write!(f, "{file}.routes.{at}"),
            Caller::DataSource(at) => write!(f, "{file}.dataSources.{at}"),
        }
    }
}

impl fmt::Display for CallPlace {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{}.calls.{}", self.caller, self.call)
    }
}

/// A place has one spelling: `01` is none.
macro_rules! place {
    ($place:ident) => {
        impl<S> Value<S> for $place {
            fn read(r: &mut Reader, _: &mut S) -> Read<Self> {
                let at = r.ahead();
                let text = r.text()?;
                $place::parse(&text).filter(|place| place.to_string() == text).ok_or_else(|| at.problem(format!("{text:?} is no place in the analyses")))
            }
            fn write(&self, w: &mut Writer, _: &S) {
                w.text(&self.to_string());
            }
        }
    };
}
place!(CallerPlace);
place!(CallPlace);

impl RecordingMeta {
    /// How many runs there were by the end of each step.
    pub fn runs(&self, model: &Model) -> Read<Vec<(String, u32)>> {
        counts(model.strings.get(self.runs.0))
    }

    /// How long the list of links is once a function has done its part of a step.
    pub fn within(&self, model: &Model) -> Read<Vec<(String, u32)>> {
        counts(model.strings.get(self.within.0))
    }
}

impl RecordedState {
    /// The calls told which of two classes of one name they mean, after each step that told some.
    pub fn settled_twins(&self, model: &mut Model) -> Read<Vec<(String, List<Str>)>> {
        let json = model.strings.get(self.settled_twins.0).to_string();
        fields(&json)?.into_iter().map(|(step, calls)| Ok((step, read_run(model, &calls)?))).collect()
    }

    /// The one body a method of an interface has, by the method.
    pub fn lone_body(&self, model: &mut Model) -> Read<Vec<RecordedLoneMethod>> {
        items(model, self.lone_body)
    }

    /// The routes that nothing reaches, which step 15 took out.
    pub fn dropped_routes(&self, model: &mut Model) -> Read<Vec<CallerPlace>> {
        items(model, self.dropped_routes)
    }
}

/// The items of a list that no table of the model holds.
fn items<T: Value<Model>>(model: &mut Model, list: Opaque) -> Read<Vec<T>> {
    let json = model.strings.get(list.0).to_string();
    read_with(&json, true, |r| {
        let mut items = Vec::new();
        r.open(Kind::List)?;
        while r.more(Kind::List)? {
            items.push(T::read(r, model)?);
        }
        Ok(items)
    })
}

/// A value of a recording, with what only a run knows.
fn read_run<T: Value<Model>>(model: &mut Model, json: &str) -> Read<T> {
    read_with(json, true, |r| T::read(r, model))
}

/// Reads one value and nothing after it. `recorded`: with what only a run knows.
fn read_with<T>(json: &str, recorded: bool, read: impl FnOnce(&mut Reader) -> Read<T>) -> Read<T> {
    let mut reader = Reader::new(json);
    reader.recorded = recorded;
    let value = read(&mut reader)?;
    reader.end()?;
    Ok(value)
}

/// A value as a recording holds it, with what only a run knows.
pub fn text<T: Value<Model>>(model: &Model, value: &T) -> String {
    let mut writer = Writer::default();
    writer.recorded = true;
    value.write(&mut writer, model);
    writer.finish()
}

/// The fields of an object, each with its value as JSON.
fn fields(json: &str) -> Read<Vec<(String, String)>> {
    read_with(json, false, |r| {
        let mut fields = Vec::new();
        r.open(Kind::Object)?;
        while r.more(Kind::Object)? {
            let key = r.key()?.into_owned();
            let mut value = Writer::default();
            r.copy(&mut value)?;
            fields.push((key, value.finish()));
        }
        Ok(fields)
    })
}

/// A text is one value of JSON, whatever it says: what is put together from it holds no field that it did not name.
fn one_value(json: &str) -> Read<()> {
    read_with(json, false, |r| r.copy(&mut Writer::default()))
}

/// An object of fields that are JSON already.
fn object<'a>(fields: impl IntoIterator<Item = (&'a str, &'a str)>) -> String {
    let mut w = Writer::default();
    w.open(Kind::Object);
    for (key, value) in fields {
        w.key(key);
        w.json(value);
    }
    w.close(Kind::Object);
    w.finish()
}

/// The fields of the input that have a file of their own, `null` where the input does not name one, each with that file:
/// `subProjects` is in `sub-projects.json`.
pub fn input_files() -> impl Iterator<Item = (&'static str, String)> {
    LinkerInput::FIELDS.iter().filter(|field| !ELSEWHERE.contains(field)).map(|field| {
        let letters = field.chars().flat_map(|c| [c.is_ascii_uppercase().then_some('-'), Some(c.to_ascii_lowercase())]);
        (*field, letters.flatten().chain(".json".chars()).collect())
    })
}

/// The value a file holds.
fn value<T: Value<Model>>(model: &mut Model, folder: &Path, file: &str) -> Whole<T> {
    read_run(model, &whole(folder, file)?).map_err(|problem| broken(file, problem))
}

/// The JSON of a file that holds one value.
fn whole(folder: &Path, file: &str) -> Whole<String> {
    std::fs::read_to_string(folder.join(file)).map_err(|error| broken(file, error))
}

/// Reads a file line by line, and says how many there are.
fn each_line(folder: &Path, file: &str, mut line: impl FnMut(&str) -> Result<(), String>) -> Whole<u32> {
    let mut reader = BufReader::new(File::open(folder.join(file)).map_err(|error| broken(file, error))?);
    let mut text = String::new();
    for number in 0.. {
        text.clear();
        let at = |why: String| Broken { line: Some(number as usize + 1), ..broken(file, why) };
        if reader.read_line(&mut text).map_err(|error| at(error.to_string()))? == 0 {
            return Ok(number);
        }
        line(&text).map_err(at)?;
    }
    unreachable!("a file has an end")
}

/// Writes a file of lines.
pub fn write_lines(folder: &Path, file: &str, lines: impl IntoIterator<Item = String>) -> Whole<()> {
    let write = || {
        let mut out = BufWriter::new(File::create(folder.join(file))?);
        for line in lines {
            writeln!(out, "{line}")?;
        }
        out.flush()
    };
    write().map_err(|error| broken(file, error))
}

/// A recording that was opened: the input and the output, and the lists in between when they are asked for.
pub struct Recording {
    folder: PathBuf,
    /// The `.ndjson` files, by name without the ending, and how many lines each has; those in `tables/` are left out.
    pub lines: Vec<(String, u32)>,
    pub meta: RecordingMeta,
    /// What went in. The analyses lie in the order of the recording, which [`CallPlace::file`] counts by.
    pub input: LinkerInput,
    pub plugins: PluginFactsTable,
    /// What came out but for the links, which are the list `13-rows`: `links` is empty.
    pub output: LinkerOutput,
}

impl Recording {
    /// Reads what went in and what came out. The model must hold no files yet: it gets those of the recording.
    pub fn open(model: &mut Model, folder: &Path) -> Whole<Recording> {
        let meta: RecordingMeta = value(model, folder, "meta.json")?;
        if meta.format != FORMAT {
            return Err(broken("meta.json", format!("format {}, where this reader knows {FORMAT}", meta.format)));
        }
        let numbers =
            |field: &str, counts: Read<Vec<(String, u32)>>| counts.map_err(|problem| broken("meta.json", format!("RecordingMeta.{field}: {problem}")));
        let mut lines = numbers("lines", counts(model.strings.get(meta.lines.0)))?;
        lines.retain(|(part, _)| !part.starts_with(TABLES));
        check_files(folder, &lines)?;
        for (step, runs) in numbers("runs", meta.runs(model))? {
            at_most(&lines, RUNS, runs).map_err(|why| broken("meta.json", format!("RecordingMeta.runs: {step}, {why}")))?;
        }
        numbers("within", meta.within(model))?;
        at_most(&lines, FANOUTS, meta.fanouts).map_err(|why| broken("meta.json", format!("RecordingMeta.fanouts: {why}")))?;

        let mut paths: Vec<String> = Vec::new();
        let count = each_line(folder, "analyses.ndjson", |line| {
            let path = Reader::new(line).ahead_text("filePath").map_err(|problem| problem.to_string())?;
            paths.push(path.ok_or("FileAnalysis.filePath: a required field that is not there")?.into_owned());
            Ok(())
        })?;
        let known = model.files.len();
        model.list_files(paths.iter().map(String::as_str));
        if model.files.len() != known + paths.len() {
            return Err(broken("analyses.ndjson", "two analyses of one file"));
        }
        let mut analyses = Vec::with_capacity(paths.len());
        each_line(folder, "analyses.ndjson", |line| {
            analyses.push(read_run::<FileAnalysis>(model, line).map_err(|problem| problem.to_string())?);
            Ok(())
        })?;
        counted(&lines, ANALYSES, count)?;

        let mut input = read_input(model, folder, &meta)?;
        input.analyses = FileAnalysis::arena_mut(model).add(analyses);
        if let Some(position) = input.loop_order.and_then(|order| order.of(model).iter().find(|position| **position >= count)) {
            return Err(broken("meta.json", format!("LinkerInput.loopOrder: {position}, where there are {count} analyses")));
        }
        let plugins = value(model, folder, "plugin-facts.json")?;
        let output = read_output(model, folder)?;
        check_needs(model, output.needs).and_then(|()| check_patches(model, &input, output.patches)).map_err(|why| broken("output.json", why))?;
        Ok(Recording { folder: folder.to_path_buf(), lines, meta, input, plugins, output })
    }

    /// The links after a step, `03-loop`.
    pub fn links(&self, model: &mut Model, step: &str) -> Whole<List<SymbolLink>> {
        self.list(model, &format!("{AFTER_STEP}{step}"))
    }

    /// The links of the passes before the linker, which join its own at step 14.
    pub fn pending_links(&self, model: &mut Model) -> Whole<List<SymbolLink>> {
        self.list(model, PENDING)
    }

    /// What the dispatch resolvers found. Step 16 adds those the list does not have yet.
    pub fn dispatch_links(&self, model: &mut Model) -> Whole<List<SymbolLink>> {
        self.list(model, DISPATCH)
    }

    fn list(&self, model: &mut Model, part: &str) -> Whole<List<SymbolLink>> {
        let mut links = Vec::new();
        let count = each_line(&self.folder, &format!("{part}.ndjson"), |line| {
            let link = read_run::<SymbolLink>(model, line).map_err(|problem| problem.to_string())?;
            self.check_link(&link)?;
            links.push(link);
            Ok(())
        })?;
        counted(&self.lines, part, count)?;
        Ok(SymbolLink::arena_mut(model).add(links))
    }

    /// The call each link of a list stands for, where one is known; `None` for a step after the linker, of which no recording
    /// says it.
    pub fn calls(&self, model: &mut Model, step: &str) -> Whole<Option<Vec<Option<CallPlace>>>> {
        let list = format!("{AFTER_STEP}{step}");
        if !has_calls(&list) {
            return Ok(None);
        }
        let file = format!("{list}.calls.json");
        let json = whole(&self.folder, &file)?;
        let mut r = Reader::new(&json);
        let mut calls = Vec::new();
        let mut read = || {
            r.open(Kind::List)?;
            while r.more(Kind::List)? {
                let at = r.ahead();
                let place: Option<CallPlace> = Value::<Model>::read(&mut r, model)?;
                if place.is_some_and(|place| place.call(&self.input, model).is_none()) {
                    return Err(at.problem("a call the analyses do not have"));
                }
                calls.push(place);
            }
            r.end()
        };
        read().map_err(|problem| broken(&file, problem))?;
        match said(&self.lines, &list) {
            Some(links) if links as usize == calls.len() => Ok(Some(calls)),
            links => Err(broken(&file, format!("{} calls, where the list has {} links", calls.len(), links.unwrap_or(0)))),
        }
    }

    /// What the steps leave for those after them beside the links.
    pub fn state(&self, model: &mut Model) -> Whole<RecordedState> {
        let at = |why: String| broken("state.json", why);
        let state: RecordedState = value(model, &self.folder, "state.json")?;
        state.settled_twins(model).map_err(|problem| at(format!("RecordedState.settledTwins: {problem}")))?;
        for RecordedLoneMethod { method, body } in state.lone_body(model).map_err(|problem| at(format!("RecordedState.loneBody: {problem}")))? {
            if body.member.calls(&self.input, model).is_none() {
                return Err(at(format!("RecordedState.loneBody: {} at {}, which the analyses do not have", model.strings.get(method), body.member)));
            }
        }
        for route in state.dropped_routes(model).map_err(|problem| at(format!("RecordedState.droppedRoutes: {problem}")))? {
            if !matches!(route.of, Caller::Route(_)) || route.calls(&self.input, model).is_none() {
                return Err(at(format!("RecordedState.droppedRoutes: {route}, which is no route of the analyses")));
            }
        }
        let links = said(&self.lines, "links-12-overloads").unwrap_or(0);
        match state.overloaded.of(model).iter().find(|at| **at >= links) {
            Some(link) => Err(at(format!("RecordedState.overloaded: link {link}, where the list has {links}"))),
            None => Ok(state),
        }
    }

    /// Reads the calls the linker resolved from scratch, in the order it did.
    pub fn runs(&self, model: &mut Model, mut each: impl FnMut(&mut Model, RecordedRun)) -> Whole<()> {
        let mut next = 0;
        let count = each_line(&self.folder, "runs.ndjson", |line| {
            let run = read_run::<RecordedRun>(model, line).map_err(|problem| problem.to_string())?;
            if run.n != next {
                return Err(format!("RecordedRun.n: {}, at the place of {next}", run.n));
            }
            next += 1;
            match (run.at, run.call) {
                (Some(at), None) if at.call(&self.input, model).is_none() => return Err(format!("RecordedRun.at: {at}, which the analyses do not have")),
                (Some(_), None) | (None, Some(_)) => {}
                _ => return Err("RecordedRun: a call is given by `at` or by `call`".to_string()),
            }
            if let Some(link) = run.link {
                self.check_link(link.of(model))?;
            }
            each(model, run);
            Ok(())
        })?;
        counted(&self.lines, RUNS, count)
    }

    fn check_link(&self, link: &SymbolLink) -> Result<(), String> {
        let needs = self.output.needs.len();
        match link.handed.map(Num::get) {
            Some(need) if need as usize >= needs => Err(format!("SymbolLink.handed: need {need}, where output.json has {needs}")),
            _ => Ok(()),
        }
    }

    /// Writes the input and the output again, into a folder that is there.
    pub fn write(&self, model: &Model, folder: &Path) -> Whole<()> {
        let one = |file: &str, json: String| write_lines(folder, file, [json]);
        let split = |file: &str, json: String| fields(&json).map_err(|problem| broken(file, problem));
        one("meta.json", text(model, &self.meta))?;
        write_lines(folder, "analyses.ndjson", self.input.analyses.of(model).iter().map(|file| text(model, file)))?;
        let input = split("the input", text(model, &LinkerInput { analyses: List::EMPTY, ..self.input }))?;
        for (field, file) in input_files() {
            one(&file, input.iter().find(|(name, _)| name == field).map_or_else(|| "null".to_string(), |(_, value)| value.clone()))?;
        }
        one("plugin-facts.json", text(model, &self.plugins))?;
        let output = split("output.json", text(model, &self.output))?;
        one("output.json", object(output.iter().filter(|(field, _)| field != "links").map(|(field, value)| (field.as_str(), value.as_str()))))
    }
}

/// Whether the calls of the links of a list are recorded too.
fn has_calls(list: &str) -> bool {
    list.strip_prefix(AFTER_STEP).is_some_and(|step| step < CHAIN)
}

/// The folder has every file of a recording and no other. Which steps left a list is what `meta.json` says.
fn check_files(folder: &Path, lines: &[(String, u32)]) -> Whole<()> {
    let mut files: Vec<String> = VALUES.map(String::from).into_iter().chain(input_files().map(|(_, file)| file)).collect();
    files.extend(LISTS.map(|list| format!("{list}.ndjson")));
    for (list, _) in lines.iter().filter(|(list, _)| !LISTS.contains(&list.as_str())) {
        if !list.starts_with(AFTER_STEP) {
            return Err(broken("meta.json", format!("RecordingMeta.lines: {list}, which is no list of a recording")));
        }
        files.push(format!("{list}.ndjson"));
        if has_calls(list) {
            files.push(format!("{list}.calls.json"));
        }
    }
    let entries = std::fs::read_dir(folder).and_then(Iterator::collect::<Result<Vec<_>, _>>).map_err(|error| broken("the folder", error))?;
    let there: Vec<String> = entries.iter().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
    if let Some(other) = there.iter().find(|file| !files.contains(file) && !UNREAD.contains(&file.as_str())) {
        return Err(broken(other, "no file of this recording"));
    }
    match files.iter().find(|file| !there.contains(file)) {
        Some(missing) => Err(broken(missing, "not there, and every recording has it")),
        None => Ok(()),
    }
}

/// The input but for the analyses. A file that holds `null` is of a field the input does not name.
fn read_input(model: &mut Model, folder: &Path, meta: &RecordingMeta) -> Whole<LinkerInput> {
    let given = |json: Opaque| model.strings.get(json.0).to_string();
    let mut fields = vec![(ANALYSES, "[]".to_string()), ("testDirectories", given(meta.test_directories)), ("wants", given(meta.wants))];
    fields.extend(meta.loop_order.map(|order| ("loopOrder", given(order))));
    for (field, file) in input_files() {
        let json = whole(folder, &file)?;
        one_value(&json).map_err(|problem| broken(&file, problem))?;
        if json.trim_end() != "null" {
            fields.push((field, json));
        }
    }
    let json = object(fields.iter().map(|(field, json)| (*field, json.as_str())));
    read_run(model, &json).map_err(|problem| broken("the input", problem))
}

/// The output but for the links.
fn read_output(model: &mut Model, folder: &Path) -> Whole<LinkerOutput> {
    let at = |why: String| broken("output.json", why);
    let mut output = fields(&whole(folder, "output.json")?).map_err(|problem| at(problem.to_string()))?;
    if output.iter().any(|(field, _)| field == "links") {
        return Err(at("LinkerOutput.links: its links are a list of their own".to_string()));
    }
    output.push(("links".to_string(), "[]".to_string()));
    let json = object(output.iter().map(|(field, json)| (field.as_str(), json.as_str())));
    read_run(model, &json).map_err(|problem| at(problem.to_string()))
}

/// An object of numbers.
fn counts(json: &str) -> Read<Vec<(String, u32)>> {
    read_with(json, false, |r| {
        let mut counts = Vec::new();
        r.open(Kind::Object)?;
        while r.more(Kind::Object)? {
            let name = r.key()?.into_owned();
            counts.push((name, r.whole(0, u32::MAX.into())? as u32));
        }
        Ok(counts)
    })
}

fn said(lines: &[(String, u32)], part: &str) -> Option<u32> {
    lines.iter().find(|(name, _)| name == part).map(|(_, count)| *count)
}

/// A number of items of a list is no more than the list has.
fn at_most(lines: &[(String, u32)], list: &str, count: u32) -> Result<(), String> {
    match said(lines, list).unwrap_or(0) {
        said if count > said => Err(format!("{count} of {list}, which has {said}")),
        _ => Ok(()),
    }
}

/// A file has the lines `meta.json` says.
fn counted(lines: &[(String, u32)], part: &str, count: u32) -> Whole<()> {
    match said(lines, part) {
        Some(said) if said == count => Ok(()),
        said => Err(broken(&format!("{part}.ndjson"), format!("{count} lines, where meta.json says {}", said.unwrap_or(0)))),
    }
}

/// Every need is at its number, and every number it names is one of a need.
fn check_needs(model: &Model, needs: List<HandedNeed>) -> Result<(), String> {
    for (at, need) in needs.of(model).iter().enumerate() {
        if need.id as usize != at {
            return Err(format!("HandedNeed.id: {}, at the place of {at}", need.id));
        }
        for site in need.sites.rows(model) {
            if let HandedNeedSites::Number(other) = site.value {
                if other as usize >= needs.len() {
                    return Err(format!("HandedNeed.sites: need {other} in need {at}, where there are {}", needs.len()));
                }
            }
        }
    }
    Ok(())
}

/// Every patch is of an import or a class its file has.
fn check_patches(model: &Model, input: &LinkerInput, patches: List<AnalysisPatch>) -> Result<(), String> {
    let of = |file: FileId| &input.analyses.of(model)[file.index()];
    for patch in patches.of(model) {
        let (what, at, len) = match patch {
            AnalysisPatch::Import(patch) => ("import", patch.of(model).import, of(patch.of(model).file).imports.len()),
            AnalysisPatch::Class(patch) => ("class", patch.of(model).class, of(patch.of(model).file).classes.len()),
        };
        if at as usize >= len {
            return Err(format!("AnalysisPatch.{what}: {at}, where the file has {len}"));
        }
    }
    Ok(())
}

/// Reads all of a recording and writes it again, into a folder that is there: what is left is held against the first.
pub fn copy(model: &mut Model, from: &Path, to: &Path) -> Whole<()> {
    let recording = Recording::open(model, from)?;
    recording.write(model, to)?;
    for (part, _) in &recording.lines {
        let file = format!("{part}.ndjson");
        if part == RUNS {
            let failed = |error| broken(&file, error);
            let mut out = BufWriter::new(File::create(to.join(&file)).map_err(failed)?);
            let mut written = Ok(());
            recording.runs(model, |model, run| {
                if written.is_ok() {
                    written = writeln!(out, "{}", text(model, &run));
                }
            })?;
            written.and_then(|()| out.flush()).map_err(failed)?;
        } else if part != ANALYSES {
            let links = recording.list(model, part)?;
            write_lines(to, &file, links.of(model).iter().map(|link| text(model, link)))?;
        }
        if let Some(calls) = part.strip_prefix(AFTER_STEP).map_or(Ok(None), |step| recording.calls(model, step))? {
            let calls = calls.iter().map(|call| call.map_or("null".to_string(), |call| text(model, &call))).collect::<Vec<_>>();
            write_lines(to, &format!("{part}.calls.json"), [format!("[{}]", calls.join(","))])?;
        }
    }
    let state = recording.state(model)?;
    write_lines(to, "state.json", [text(model, &state)])
}
