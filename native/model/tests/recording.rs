//! Recordings of runs of the symbol linker, written by hand: what is read of them, that writing gives the same, and what an
//! error names.

use model::recording::{copy, input_files, text, CallPlace, Caller, CallerPlace, RecordedRun, Recording};
use model::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const META: &str = r#"{"format":1,"engine":"1.0.0","languages":["typescript"],"testDirectories":["spec"],"wants":{"attributeWrites":true},"lines":{"analyses":2,"links-03-loop":2,"links-08-fanouts":0,"links-12-overloads":1,"runs":5,"tables/heirs":1,"pending-links":1,"links-15-live":1,"dispatch-links":0},"runs":{"03-loop":3},"fanouts":0,"within":{"pickOverloads":1},"loopOrder":[1,0]}"#;
const CLUB: &str = r#"{"filePath":"src/club.ts","language":"typescript","functions":[{"name":"transfer","calls":[{"name":"add","kind":"cross-file","target":null,"line":4}],"line":2,"endLine":6}],"classes":[{"name":"Club","kind":"class","methods":[{"name":"sign","calls":[{"name":"transfer","kind":"internal","target":null,"line":10}],"line":9,"endLine":11}],"line":8,"endLine":12}],"routes":[{"path":"/clubs","httpMethod":"GET","kind":"api","handler":"list","calls":[{"name":"clubs","kind":"internal","target":null,"line":20}],"middleware":[],"line":20}],"dataSources":[{"name":"Clubs","kind":"store","calls":[{"name":"fetch","kind":"api-call","target":null,"line":31}],"line":30}]}"#;
const BENCH: &str = r#"{"filePath":"src/bench.ts","language":"typescript","functions":[{"name":"add","line":1,"endLine":3}]}"#;
const LINK: &str = r#"{"sourceFile":"src/club.ts","sourceSymbol":"transfer","sourceLine":4,"callName":"add","targetFile":"src/bench.ts","targetSymbol":"add","targetLine":1,"confidence":"EXTRACTED""#;
const PLUGINS: &str = r#"{"shared":{"sourceExtension":{"source":"\\.ts$","flags":""}},"manifests":{},"loaded":{}}"#;
const STATE: &str = r#"{"settledTwins":{"03-loop":["src/club.ts:4"]},"loneBody":[["Bench.add",{"file":"src/club.ts","symbol":"Club.sign","member":"1.classes.0.methods.0","testHasOwn":true}]],"members":["Club.sign"],"overloaded":[0],"droppedRoutes":["1.routes.0"]}"#;
const NEED: &str = r#"{"id":0,"inSolve":0,"owner":{"file":"src/club.ts","symbol":"transfer","line":2},"sites":{"src/club.ts\u000010\u0000sign":0}}"#;

/// JSON of a `T` with all that a recording holds: what a short text leaves out is empty.
fn all<T: Value<Model>>(short: &str) -> String {
    let mut model = Model::default();
    model.list_files(["src/bench.ts", "src/club.ts"]);
    let value: T = read(&mut model, short).unwrap();
    text(&model, &value)
}

/// A recording of two files, in a folder of its own.
fn recording(name: &str) -> PathBuf {
    let folder = folder(name);
    let [bench, club] = [BENCH, CLUB].map(all::<FileAnalysis>);
    for (_, file) in input_files() {
        put(&folder, &file, "null");
    }
    let handed = format!("{LINK},\"handed\":0}}");
    let link = format!("{LINK}}}");
    let runs = [
        format!(r#"{{"n":0,"file":"src/club.ts","symbol":"transfer","link":{link},"at":"1.functions.0.calls.0"}}"#),
        r#"{"n":1,"file":"src/club.ts","symbol":"Club.sign","link":null,"at":"1.classes.0.methods.0.calls.0","reference":true}"#.to_string(),
        r#"{"n":2,"file":"src/club.ts","symbol":"Club.sign","link":null,"call":{"name":"bench.add","kind":"internal","target":null,"line":10},"tail":"add","written":"src/bench.ts","resolving":["add"],"extra":1}"#.to_string(),
        r#"{"n":3,"file":"src/club.ts","symbol":"GET /clubs","link":null,"at":"1.routes.0.calls.0"}"#.to_string(),
        r#"{"n":4,"file":"src/club.ts","symbol":"Clubs","link":null,"at":"1.dataSources.0.calls.0"}"#.to_string(),
    ];
    for (file, text) in [
        ("meta.json", META),
        ("analyses.ndjson", &format!("{bench}\n{club}")),
        ("sub-projects.json", "[]"),
        ("package-keys.json", r#"[{"ecosystem":"npm","name":"scoreboard","key":"scoreboard"}]"#),
        ("packages.json", r#"{"declared":[{"name":"scoreboard","ecosystem":"npm"}],"workspaceNames":["league"]}"#),
        ("plugin-facts.json", &all::<PluginFactsTable>(PLUGINS)),
        ("links-03-loop.ndjson", &format!("{link}\n{handed}")),
        ("links-03-loop.calls.json", r#"["1.functions.0.calls.0",null]"#),
        ("links-08-fanouts.calls.json", "[]"),
        ("links-12-overloads.ndjson", &link),
        ("links-12-overloads.calls.json", "[null]"),
        ("links-15-live.ndjson", &link),
        ("pending-links.ndjson", &link),
        ("runs.ndjson", &runs.join("\n")),
        ("state.json", STATE),
        ("output.json", &format!(r#"{{"needs":[{NEED}],"patches":[]}}"#)),
        ("times.json", r#"{"whole":12}"#),
    ] {
        put(&folder, file, text);
    }
    for list in ["links-08-fanouts", "dispatch-links"] {
        fs::write(folder.join(format!("{list}.ndjson")), "").unwrap();
    }
    fs::create_dir(folder.join("tables")).unwrap();
    put(&folder, "tables/heirs.ndjson", r#"["Club",["Bench"]]"#);
    folder
}

fn folder(name: &str) -> PathBuf {
    let folder = Path::new(env!("CARGO_TARGET_TMPDIR")).join("recordings").join(name);
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    folder
}

fn put(folder: &Path, file: &str, text: &str) {
    fs::write(folder.join(file), format!("{text}\n")).unwrap();
}

#[test]
fn a_recording_gives_the_input_and_what_each_step_leaves() {
    let folder = recording("read");
    let mut model = Model::default();
    let run = Recording::open(&mut model, &folder).unwrap();
    assert_eq!(run.input.analyses.of(&model).iter().map(|file| file.file_path.index()).collect::<Vec<_>>(), [0, 1]);
    assert_eq!(run.input.wants.unwrap().of(&model).attribute_writes, Some(true));
    assert_eq!(run.input.loop_order.unwrap().of(&model), [1, 0]);
    assert!(run.input.sub_projects.unwrap().is_empty());
    assert_eq!(model.strings.get(run.input.packages.unwrap().of(&model).workspace_names.of(&model)[0]), "league");
    assert_eq!(run.meta.runs(&model).unwrap(), [("03-loop".to_string(), 3)]);
    assert_eq!(run.meta.within(&model).unwrap(), [("pickOverloads".to_string(), 1)]);
    assert!(run.output.links.is_empty());

    let links = run.links(&mut model, "03-loop").unwrap();
    assert_eq!(links.of(&model).iter().map(|link| link.handed.is_some()).collect::<Vec<_>>(), [false, true]);
    let calls = run.calls(&mut model, "03-loop").unwrap().unwrap();
    let call = calls[0].unwrap();
    assert_eq!((call.caller.file, call.caller.of, call.call), (1, Caller::Function(0), 0));
    assert_eq!(model.strings.get(call.call(&run.input, &model).unwrap().of(&model).name), "add");
    assert_eq!(calls[1], None);
    assert_eq!(run.calls(&mut model, "12-overloads").unwrap(), Some(vec![None]));
    assert_eq!(run.calls(&mut model, "15-live").unwrap(), None);
    assert_eq!((run.pending_links(&mut model).unwrap().len(), run.dispatch_links(&mut model).unwrap().len()), (1, 0));

    let state = run.state(&mut model).unwrap();
    let [(step, calls)] = &state.settled_twins(&mut model).unwrap()[..] else { panic!("one step") };
    assert_eq!((step.as_str(), calls.len()), ("03-loop", 1));
    assert_eq!(state.lone_body(&mut model).unwrap()[0].body.member.to_string(), "1.classes.0.methods.0");
    assert_eq!(state.dropped_routes(&mut model).unwrap(), [CallerPlace { file: 1, of: Caller::Route(0) }]);

    let mut seen: Vec<RecordedRun> = Vec::new();
    run.runs(&mut model, |_, run| seen.push(run)).unwrap();
    let run_input = run.input;
    assert_eq!(
        seen.iter().map(|run| (run.link.is_some(), run.extra)).collect::<Vec<_>>(),
        [(true, None), (false, None), (false, Some(1)), (false, None), (false, None)]
    );
    assert_eq!(seen[1].at.unwrap().caller.of, Caller::Method { class: 0, method: 0 });
    assert_eq!((seen[2].at, seen[2].written.map(FileId::index)), (None, Some(0)));
    let called = |run: usize| model.strings.get(seen[run].at.unwrap().call(&run_input, &model).unwrap().of(&model).name);
    assert_eq!((called(3), called(4)), ("clubs", "fetch"));
}

#[test]
fn a_copy_holds_what_the_first_does() {
    let (from, to) = (recording("from"), folder("to"));
    copy(&mut Model::default(), &from, &to).unwrap();
    for entry in fs::read_dir(&from).unwrap() {
        let file = entry.unwrap().file_name();
        if file == "times.json" || file == "tables" {
            continue;
        }
        let texts = [&from, &to].map(|folder| fs::read_to_string(folder.join(&file)).unwrap());
        assert_eq!(texts[0], texts[1], "{file:?}");
    }
}

#[test]
fn a_part_the_input_does_not_name_is_null() {
    let (from, to) = (recording("unnamed"), folder("unnamed-copy"));
    put(&from, "packages.json", "null");
    let mut model = Model::default();
    let run = Recording::open(&mut model, &from).unwrap();
    assert!(run.input.packages.is_none() && run.input.sub_projects.is_some());
    run.write(&model, &to).unwrap();
    assert_eq!(fs::read_to_string(to.join("packages.json")).unwrap(), "null\n");
}

#[test]
fn a_call_is_found_at_once_among_many() {
    let mut model = Model::default();
    let run = Recording::open(&mut model, &recording("many")).unwrap();
    let transfer = run.input.analyses.of(&model)[1].functions.ids().next().unwrap();
    let call = transfer.of(&model).calls.of(&model)[0];
    transfer.of_mut(&mut model).calls = CallInfo::arena_mut(&mut model).add(vec![call; 1_000_000]);
    let at = |call: u32| CallPlace { caller: CallerPlace { file: 1, of: Caller::Function(0) }, call };
    let started = Instant::now();
    for last in 999_000..1_000_000 {
        assert!(at(last).call(&run.input, &model).is_some());
    }
    assert!(started.elapsed() < Duration::from_secs(1), "a thousand calls took {:?}", started.elapsed());
    assert!(at(1_000_000).call(&run.input, &model).is_none());
}

#[test]
fn what_only_a_run_knows_stays_out_of_other_json() {
    let mut model = Model::default();
    let run = Recording::open(&mut model, &recording("handed")).unwrap();
    let link = run.links(&mut model, "03-loop").unwrap().of(&model)[1];
    assert!(text(&model, &link).ends_with(r#","handed":0}"#));
    assert!(!write(&model, &link).contains("handed"));
    let error = read::<_, SymbolLink>(&mut model, &format!("{LINK},\"handed\":0}}")).unwrap_err().to_string();
    assert!(error.starts_with("SymbolLink.handed: a field the types do not state"), "{error}");
}

/// What reading and writing a recording says when `change` has been made to it.
fn error(name: &str, change: impl FnOnce(&Path)) -> String {
    let (from, to) = (recording(name), folder(&format!("{name}-copy")));
    change(&from);
    copy(&mut Model::default(), &from, &to).unwrap_err().to_string()
}

#[test]
fn what_is_not_in_the_format_is_an_error_with_its_place() {
    let link = |more: &str| format!("{LINK}}}\n{LINK},{more}}}");
    let [bench, club] = [BENCH, CLUB].map(all::<FileAnalysis>);
    let run = |fields: &str| format!(r#"{{"n":0,"file":"src/club.ts","symbol":"transfer",{fields}}}"#);
    let meta = |from: &str, to: &str| {
        assert!(META.contains(from), "{from}");
        META.replacen(from, to, 1)
    };
    let state = |from: &str, to: &str| {
        assert!(STATE.contains(from), "{from}");
        STATE.replacen(from, to, 1)
    };
    let output = |needs: &str, more: &str| format!(r#"{{"needs":[{needs}],"patches":[]{more}}}"#);
    let patch = |patch: &str| format!(r#"{{"needs":[{NEED}],"patches":[{{"file":"src/club.ts",{patch}}}]}}"#);
    for (name, file, text, said) in [
        ("field", "links-03-loop.ndjson", link(r#""club":1"#), "links-03-loop.ndjson:2: SymbolLink.club: a field the types do not state"),
        ("need", "links-03-loop.ndjson", link(r#""handed":1"#), "links-03-loop.ndjson:2: SymbolLink.handed: need 1, where output.json has 1"),
        ("half", "links-03-loop.ndjson", link(r#""twin":"\ud83d""#), "links-03-loop.ndjson:2: SymbolLink.twin: "),
        ("short", "links-03-loop.ndjson", format!("{LINK}}}"), "links-03-loop.ndjson: 1 lines, where meta.json says 2"),
        ("pending", "pending-links.ndjson", format!("{LINK},\"handed\":3}}"), "pending-links.ndjson:1: SymbolLink.handed: need 3, where output.json has 1"),
        (
            "waits",
            "runs.ndjson",
            run(&format!(r#""at":"1.functions.0.calls.0","link":{LINK},"handed":7}}"#)),
            "runs.ndjson:1: SymbolLink.handed: need 7, where output.json has 1",
        ),
        (
            "unmade",
            "runs.ndjson",
            run(r#""at":"1.functions.0.calls.9","link":null"#),
            "runs.ndjson:1: RecordedRun.at: 1.functions.0.calls.9, which the analyses do not have",
        ),
        ("neither", "runs.ndjson", run(r#""link":null"#), "runs.ndjson:1: RecordedRun: a call is given by `at` or by `call`"),
        ("unsaid", "runs.ndjson", run(r#""at":"1.functions.0.calls.0""#), "runs.ndjson:1: RecordedRun.link: a required field that is not there"),
        (
            "number",
            "runs.ndjson",
            run(r#""at":"1.functions.0.calls.0","link":null"#).replace("\"n\":0", "\"n\":1"),
            "runs.ndjson:1: RecordedRun.n: 1, at the place of 0",
        ),
        ("fewer runs", "runs.ndjson", run(r#""at":"1.functions.0.calls.0","link":null"#), "runs.ndjson: 1 lines, where meta.json says 5"),
        (
            "spelling",
            "links-03-loop.calls.json",
            r#"["1.functions.00.calls.0",null]"#.into(),
            r#"links-03-loop.calls.json: "1.functions.00.calls.0" is no place in the analyses (at byte 1)"#,
        ),
        (
            "no call",
            "links-03-loop.calls.json",
            r#"[null,"1.classes.0.methods.0.calls.1"]"#.into(),
            "links-03-loop.calls.json: a call the analyses do not have (at byte 6)",
        ),
        ("fewer calls", "links-03-loop.calls.json", "[null]".into(), "links-03-loop.calls.json: 1 calls, where the list has 2 links"),
        ("overloaded", "state.json", state(r#""overloaded":[0]"#, r#""overloaded":[1]"#), "state.json: RecordedState.overloaded: link 1, where the list has 1"),
        (
            "no route",
            "state.json",
            state("1.routes.0", "1.functions.0"),
            "state.json: RecordedState.droppedRoutes: 1.functions.0, which is no route of the analyses",
        ),
        ("route", "state.json", state("1.routes.0", "1.routes.1"), "state.json: RecordedState.droppedRoutes: 1.routes.1, which is no route of the analyses"),
        (
            "body",
            "state.json",
            state(r#""1.classes.0.methods.0""#, r#""1.classes.0.methods.1""#),
            "state.json: RecordedState.loneBody: Bench.add at 1.classes.0.methods.1, which the analyses do not have",
        ),
        (
            "half lone body",
            "state.json",
            STATE.replace(",\"testHasOwn\":true", ""),
            "state.json: RecordedState.loneBody: RecordedLoneBody.testHasOwn: a required field that is not there",
        ),
        ("twins", "state.json", state(r#"["src/club.ts:4"]"#, "[4]"), "state.json: RecordedState.settledTwins: "),
        ("no members", "state.json", state(r#""members":["Club.sign"],"#, ""), "state.json: RecordedState.members: a required field that is not there"),
        ("format", "meta.json", meta("\"format\":1", "\"format\":2"), "meta.json: format 2, where this reader knows 1"),
        ("no languages", "meta.json", meta(r#""languages":["typescript"],"#, ""), "meta.json: RecordingMeta.languages: a required field that is not there"),
        ("below", "meta.json", meta("\"03-loop\":3", "\"03-loop\":-3"), "meta.json: RecordingMeta.runs: "),
        ("more runs", "meta.json", meta("\"03-loop\":3", "\"03-loop\":6"), "meta.json: RecordingMeta.runs: 03-loop, 6 of runs, which has 5"),
        ("within", "meta.json", meta("\"pickOverloads\":1", "\"pickOverloads\":true"), "meta.json: RecordingMeta.within: "),
        ("fanouts", "meta.json", meta("\"fanouts\":0", "\"fanouts\":1"), "meta.json: RecordingMeta.fanouts: 1 of links-08-fanouts, which has 0"),
        ("order", "meta.json", meta("\"loopOrder\":[1,0]", "\"loopOrder\":[1,2]"), "meta.json: LinkerInput.loopOrder: 2, where there are 2 analyses"),
        ("list", "meta.json", meta("\"runs\":5", "\"runs\":5,\"stadiums\":0"), "meta.json: RecordingMeta.lines: stadiums, which is no list of a recording"),
        ("no list", "meta.json", meta("\"runs\":5", "\"runs\":5,\"links-13-rows\":0"), "links-13-rows.ndjson: not there, and every recording has it"),
        ("twice", "analyses.ndjson", format!("{bench}\n{bench}"), "analyses.ndjson: two analyses of one file"),
        ("one", "analyses.ndjson", club.clone(), "analyses.ndjson: 1 lines, where meta.json says 2"),
        ("unnamed file", "analyses.ndjson", format!("{bench}\n{{}}"), "analyses.ndjson:2: FileAnalysis.filePath: a required field that is not there"),
        (
            "line",
            "analyses.ndjson",
            format!("{bench}\n{}", club.replacen('{', r#"{"club":1,"#, 1)),
            "analyses.ndjson:2: FileAnalysis.club: a field the types do not state",
        ),
        ("left out", "analyses.ndjson", format!("{bench}\n{CLUB}"), "analyses.ndjson:2: "),
        ("facts", "plugin-facts.json", PLUGINS.into(), "plugin-facts.json: SharedFacts."),
        ("projects", "sub-projects.json", r#"[{"goals":1}]"#.into(), "the input: SubProject.goals: a field the types do not state"),
        ("no projects", "sub-projects.json", String::new(), "sub-projects.json: "),
        ("two values", "packages.json", r#"null,"loopOrder":[0]"#.into(), "packages.json: "),
        ("no keys", "package-keys.json", "null".into(), "the input: LinkerInput.packageKeys: a required field that is not there"),
        ("links", "output.json", output(NEED, r#","links":[]"#), "output.json: LinkerOutput.links: its links are a list of their own"),
        ("nothing", "output.json", "{}".into(), "output.json: LinkerOutput.needs: a required field that is not there"),
        ("place", "output.json", output(&NEED.replace("\"id\":0", "\"id\":1"), ""), "output.json: HandedNeed.id: 1, at the place of 0"),
        ("site", "output.json", output(&NEED.replace("sign\":0", "sign\":4"), ""), "output.json: HandedNeed.sites: need 4 in need 0, where there are 1"),
        ("import", "output.json", patch(r#""import":0,"specifiers":[]"#), "output.json: AnalysisPatch.import: 0, where the file has 0"),
        ("class", "output.json", patch(r#""class":1,"name":"Club","namespace":"League""#), "output.json: AnalysisPatch.class: 1, where the file has 1"),
    ] {
        let error = error(name, |folder| put(folder, file, &text));
        assert!(error.starts_with(said), "{name}: {error}");
    }
}

#[test]
fn a_recording_has_all_its_files_and_no_other() {
    let files: Vec<String> = fs::read_dir(recording("files")).unwrap().map(|entry| entry.unwrap().file_name().into_string().unwrap()).collect();
    let error = |name: &str, change: &dyn Fn(&Path)| error(name, change);
    assert!(error("less", &|folder| fs::remove_file(folder.join("meta.json")).unwrap()).starts_with("meta.json: "));
    for file in files.iter().filter(|file| !["meta.json", "times.json", "tables"].contains(&file.as_str())) {
        assert_eq!(error("less", &|folder| fs::remove_file(folder.join(file)).unwrap()), format!("{file}: not there, and every recording has it"));
    }
    for file in [
        "links-13-rows.ndjson",
        "links-15-live.calls.json",
        "runs.calls.json",
        "wants.json",
        "analyses.json",
        "subProjects.json",
        "stadiums.json",
        "stadiums-.json",
        "sub-über.json",
        "notes.txt",
    ] {
        assert_eq!(error("more", &|folder| put(folder, file, "null")), format!("{file}: no file of this recording"));
    }
}
