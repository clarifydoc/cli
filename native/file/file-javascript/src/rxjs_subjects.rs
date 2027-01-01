//! Subjects of RxJS that a class sends on and listens to itself.

use file_core::File;
use js_regex::{dynamic, escape, js_regex};
use lookup::{LookupMap, LookupSet};
use model::is_space;

use crate::descriptor_values::add_descriptor_calls;
use crate::index::Names;
use crate::prepare::{Outcome, Prepared};
use crate::records::{Analysis, Call, Class, Function};
use crate::shared::call_graph::is_handed_on_name;
use crate::shared::text_scan::LineStarts;

/// Adds to what another preparation has made of a file that its subjects are read when the file is, and what its objects describe.
///
// port: src/extractors/plugins/javascript/rxjs-subjects.ts#withSubjectTriggers@685f754dbdc5
pub fn with_subject_triggers<'t>(prepared: Option<Outcome<'t>>, file: &File<'t>, language: &str) -> Option<Outcome<'t>> {
    let mut prepared = match prepared {
        None => None,
        Some(Outcome::Read(prepared)) => Some(prepared),
        other => return other,
    };
    let raw = file.text;
    let has_subjects = js_regex!(r"\.next\s*\(").test(raw) && js_regex!(r"Subject\b").test(raw);
    let has_objects = js_regex!(r"\bclass\b").test(raw) && js_regex!(r"=\s*(?:\[\s*)?\{").test(raw);
    if has_subjects || has_objects {
        let language = if language == "javascript" { "javascript" } else { "typescript" };
        let of_file = prepared.get_or_insert_with(|| Prepared::new(raw.to_owned(), language));
        if has_subjects {
            of_file.finish.push(Box::new(move |analysis, _| add_subject_triggers(analysis, raw)));
        }
        if has_objects {
            of_file.finish.push(Box::new(|analysis, index| add_descriptor_calls(index, analysis)));
        }
    }
    prepared.map(Outcome::Read)
}

/// A function of the file, by its place among those of the analysis.
#[derive(Clone, Copy, PartialEq)]
enum Held {
    Method(usize, usize),
    Function(usize),
}

impl Held {
    fn of<'a, 't>(self, analysis: &'a mut Analysis<'t>) -> &'a mut Function<'t> {
        match self {
            Held::Method(class, method) => &mut analysis.classes[class].methods[method],
            Held::Function(function) => &mut analysis.functions[function],
        }
    }
}

/// The functions of a class with their lines: its methods, and what is written in place in one and handed on
/// (`closed.subscribe(() => this.reload$.next())`).
struct Methods(Vec<(Held, u32, u32)>);

impl Methods {
    fn of(analysis: &Analysis, number: usize) -> Self {
        let class: &Class = &analysis.classes[number];
        let own = class.methods.iter().enumerate().map(|(method, function)| (Held::Method(number, method), function));
        let is_inside = |function: &Function| function.line >= class.line && function.end_line <= class.end_line && is_handed_on_name(&function.name);
        let handed = analysis.functions.iter().enumerate().filter(|(_, function)| is_inside(function)).map(|(at, function)| (Held::Function(at), function));
        Methods(own.chain(handed).map(|(held, function)| (held, function.line, function.end_line)).collect())
    }

    /// The shortest one around a line.
    fn around(&self, line: u32) -> Option<Held> {
        let around = self.0.iter().filter(|(_, first, last)| *first <= line && line <= *last);
        around.min_by_key(|(_, first, last)| i64::from(*last) - i64::from(*first)).map(|(held, _, _)| *held)
    }
}

/// What the listeners of a subject call, and the functions that they stand in.
#[derive(Default)]
struct Reached<'t> {
    calls: Vec<Call<'t>>,
    holders: Vec<Held>,
}

/// `this.reload$.next(…)` runs what the same class made of that subject with
/// `this.reload$.pipe(debounceTime(300), switchMap(() => this.clubs.list())).subscribe(…)`, also under the name of an
/// `x = this.reload$.asObservable()`: the function that sends calls what the listener calls, at the line where it sends.
///
// port: src/extractors/plugins/javascript/rxjs-subjects.ts#addSubjectTriggers@a05a1f99f995
fn add_subject_triggers<'t>(analysis: &mut Analysis<'t>, raw: &'t str) {
    if !js_regex!(r"\.next\s*\(").test(raw) || !js_regex!(r"\b(?:Subject|ReplaySubject|BehaviorSubject|AsyncSubject)\b").test(raw) {
        return;
    }
    let made = js_regex!(
        r"(?<![\w$.])(?:(?:public|private|protected|readonly|static)\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*new\s+(?:Subject|ReplaySubject|BehaviorSubject|AsyncSubject)\b",
        "g"
    );
    // The names to listen on, each with its subject, in the order in which they came. A subject is one for itself.
    let mut observed: Vec<(&str, &str)> = Vec::new();
    let mut at: LookupMap<&str, usize> = LookupMap::new();
    for name in made.match_all(raw).filter_map(|subject| subject.get(1)) {
        at.entry(name).or_insert_with(|| {
            observed.push((name, name));
            observed.len() - 1
        });
    }
    let subjects = observed.len();
    if subjects == 0 {
        return;
    }
    let handed = js_regex!(
        r"(?<![\w$.])(?:(?:public|private|protected|readonly)\s+)*([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:this\.)?([A-Za-z_$][\w$]*)\s*\.asObservable\s*\(\s*\)",
        "g"
    );
    for (name, subject) in handed.match_all(raw).filter_map(|observable| Some((observable.get(1)?, observable.get(2)?))) {
        if at.get(subject).is_some_and(|at| *at < subjects) {
            let place = *at.entry(name).or_insert_with(|| {
                observed.push((name, subject));
                observed.len() - 1
            });
            observed[place].1 = subject;
        }
    }

    let of_rxjs = analysis.imports.iter().filter(|import| js_regex!(r"^rxjs(?:\/|$)").test(&*import.source));
    let mut rxjs = Names::default();
    of_rxjs.flat_map(|import| &import.specifiers).for_each(|name| {
        rxjs.insert(name.clone());
    });
    let lines = LineStarts::of(raw);
    for class in 0..analysis.classes.len() {
        let methods = Methods::of(analysis, class);
        let reached = listeners(analysis, raw, &lines, &observed, &methods, &rxjs);
        for (subject, reached) in reached {
            let sent = dynamic(&[r"(?<![\w$.])(?:this\.)?", &escape(subject), r"\s*\.next\s*\("].concat(), "g").expect("a name is a pattern");
            for next in sent.match_all(raw) {
                let line = lines.line(next.start());
                // Where the listener is made nothing is sent to it.
                let Some(sender) = methods.around(line).filter(|sender| !reached.holders.contains(sender)) else { continue };
                add_calls(sender.of(analysis), &reached.calls, line);
            }
        }
    }
}

/// What the listeners in a class call, by their subjects.
fn listeners<'t>(
    analysis: &mut Analysis<'t>,
    raw: &'t str,
    lines: &LineStarts,
    observed: &[(&'t str, &'t str)],
    methods: &Methods,
    rxjs: &Names<'t>,
) -> Vec<(&'t str, Reached<'t>)> {
    let mut all: Vec<(&str, Reached)> = Vec::new();
    for (name, subject) in observed {
        let listened = dynamic(&[r"(?<![\w$.])(?:this\.)?", &escape(name), r"\s*\.(?:pipe|subscribe)\s*\("].concat(), "g").expect("a name is a pattern");
        for listener in listened.match_all(raw) {
            let from = lines.line(listener.start());
            let Some(holder) = methods.around(from) else { continue };
            let end = statement_end(raw, listener.start());
            if !js_regex!(r"\.subscribe\s*\(").test(&raw[listener.start()..end]) {
                continue;
            }
            let to = lines.line(end - 1);
            let calls = holder.of(analysis).calls.iter().filter(|call| from <= call.line && call.line <= to && is_project_call(call, rxjs));
            let calls: Vec<Call> = calls.cloned().collect();
            if calls.is_empty() {
                continue;
            }
            let place = all.iter().position(|(known, _)| known == subject).unwrap_or_else(|| {
                all.push((subject, Reached::default()));
                all.len() - 1
            });
            all[place].1.calls.extend(calls);
            all[place].1.holders.push(holder);
        }
    }
    all
}

/// Gives a function the calls that it has none of the name of yet.
fn add_calls<'t>(sender: &mut Function<'t>, calls: &[Call<'t>], line: u32) {
    let mut known: LookupSet<String> = sender.calls.iter().map(|call| call.name.to_string()).collect();
    for call in calls {
        if known.insert(call.name.to_string()) {
            let mut order = call.order.clone();
            if call.confidence.is_none() {
                order.push(("confidence", "alternative"));
            }
            sender.calls.push(Call { line, confidence: Some("INFERRED"), order, ..call.clone() });
        }
    }
}

/// Whether a call can be one of a function of the project: `this.clubs.list`, `search`, and no operator or member of a parameter.
///
// port: src/extractors/plugins/javascript/rxjs-subjects.ts#isProjectCall@e2e67e4b7a5b
fn is_project_call<'t>(call: &Call<'t>, rxjs: &Names<'t>) -> bool {
    let last = call.name.rsplit('.').next().unwrap_or_default();
    if matches!(last, "pipe" | "subscribe" | "asObservable" | "next" | "error" | "complete" | "unsubscribe") || rxjs.contains(&call.name) {
        return false;
    }
    call.name.starts_with("this.") || !call.name.contains('.')
}

/// Where a chain ends: behind a `;`, or at the end of a line outside all brackets that no `.` goes on from.
///
// port: src/extractors/plugins/javascript/rxjs-subjects.ts#statementEnd@a7721c100a72
fn statement_end(source: &str, from: usize) -> usize {
    let bytes = source.as_bytes();
    let (mut depth, mut at) = (0, from);
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'"' | b'\'' | b'`' => {
                at += 1;
                while bytes.get(at).is_some_and(|inside| *inside != byte) {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
            }
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth < 0 {
                    return at;
                }
            }
            b';' if depth == 0 => return at + 1,
            b'\n' if depth == 0 && !goes_on(&source[at + 1..]) => return at,
            _ => {}
        }
        at += 1;
    }
    source.len()
}

/// Whether a chain goes on in what is next: `/^\s*\./` in the next 199 signs.
fn goes_on(rest: &str) -> bool {
    rest.chars().take(199).find(|sign| !is_space(*sign)) == Some('.')
}

#[cfg(test)]
mod tests {
    use file_core::pieces::json;

    use super::*;
    use crate::records::Import;

    fn call(name: &str, line: u32) -> Call<'_> {
        Call { name: name.into(), line, ..Call::default() }
    }

    fn method<'t>(name: &'t str, line: u32, end_line: u32, calls: Vec<Call<'t>>) -> Function<'t> {
        Function { name: name.into(), line, end_line, calls: calls.into(), ..Function::default() }
    }

    #[test]
    fn who_sends_calls_what_the_listener_calls() {
        let text = r#"import { Subject, map } from "rxjs";
class Table {
  private reload$ = new Subject<string>();
  readonly rows$ = this.reload$.asObservable();
  lost$ = new BehaviorSubject(1);
  constructor() {
    this.rows$.pipe(map((x) => this.clubs.list(x)))
      .subscribe((r) => show(r, ";"));
    this.lost$.pipe(map(() => 1));
    this.lost$.subscribe(() => table.sort());
  }
  search(name) {
    this.reload$.next(name);
  }
  show() { this.reload$.next(1); }
}
"#;
        let heard = vec![
            call("this.rows$.pipe", 7),
            call("map", 7),
            Call { alternative: true, ..call("this.clubs.list", 7) },
            Call { confidence: Some("EXTRACTED"), alternative: true, ..call("show", 8) },
            call("table.sort", 10),
        ];
        let methods = vec![method("constructor", 6, 11, heard), method("search", 12, 14, Vec::new()), method("show", 15, 15, vec![call("show", 15)])];
        let mut analysis = Analysis {
            imports: vec![Import { source: "rxjs".into(), specifiers: vec!["Subject".into(), "map".into()], ..Import::default() }],
            classes: vec![Class { line: 2, end_line: 16, methods, ..Class::default() }],
            ..Analysis::default()
        };
        add_subject_triggers(&mut analysis, text);
        let calls = |method: usize| analysis.classes[0].methods[method].calls.iter().map(json).collect::<Vec<_>>();
        assert_eq!(calls(0).len(), 5);
        let list =
            |line: u32| format!(r#"{{"name":"this.clubs.list","kind":"internal","target":null,"line":{line},"alternative":true,"confidence":"INFERRED"}}"#);
        let show = r#"{"name":"show","kind":"internal","target":null,"line":13,"confidence":"INFERRED","alternative":true}"#;
        assert_eq!(calls(1), [list(13), show.to_owned()]);
        assert_eq!(calls(2), [r#"{"name":"show","kind":"internal","target":null,"line":15}"#.to_owned(), list(15)]);
    }

    #[test]
    fn where_a_chain_ends() {
        let end = |text: &'static str| &text[..statement_end(text, 0)];
        assert_eq!(end("a.pipe(b)\n  .subscribe(c)\nd()"), "a.pipe(b)\n  .subscribe(c)");
        assert_eq!(end("a.pipe(';\\'', `)`); b()"), "a.pipe(';\\'', `)`);");
        assert_eq!(end("a.pipe(b))"), "a.pipe(b)");
        assert_eq!(end("a.pipe(b"), "a.pipe(b");
    }

    #[test]
    fn a_text_with_subjects_is_worked_on_once_it_is_read() {
        let steps = |text: &str| match with_subject_triggers(None, &File { text, ..File::default() }, "javascript") {
            Some(Outcome::Read(prepared)) => prepared.finish.len(),
            _ => 0,
        };
        assert_eq!(steps("a$ = new Subject(); a$.next (1)"), 1);
        assert_eq!(steps("class Club { a = [{}]; b = new Subject(); c() { this.b.next(1) } }"), 2);
        assert_eq!(steps("class Club {}"), 0);
    }
}
