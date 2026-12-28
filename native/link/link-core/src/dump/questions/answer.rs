//! How an answer is told: JSON with the fields of a record in the order of the alphabet and those that say nothing left
//! out; `null` for what is known to be nothing and `undefined` where nothing is said. A record of the input is told by its
//! place (`{"$at":"4.functions.6"}`), an analysis by its path (`{"$file":"club.go"}`).

use super::Params;
use crate::classes::Hit;
use crate::dump::lines::{at, json, list, map, texts, Places, Record};
use crate::dump::{members, symbols};
use crate::{Cx, Link, Point, Res, Segment, SymbolDef, Told, TypeRef};
use link_api::Text;
use model::{CallInfo, FileId, FunctionInfo, Id, Kind, ModuleBindingInfo, Writer};
use std::cell::OnceCell;
use std::fmt::Write as _;
use std::hint::black_box;

/// How a link is told, a JSON object with its fields in any order.
pub type TellLink = fn(Cx, &Link) -> String;

/// Takes the answer of one question. Every method gives `Ok(())`, so that an arm ends with it.
pub struct Answer<'r, 'm> {
    cx: Cx<'r, 'm>,
    tell_link: TellLink,
    /// `None` on the clock: what the function gave is looked at, and nothing is written.
    said: Option<String>,
    places: OnceCell<Places>,
}

impl<'r, 'm> Answer<'r, 'm> {
    pub fn new(cx: Cx<'r, 'm>, tell_link: TellLink, on_the_clock: bool) -> Self {
        Answer { cx, tell_link, said: (!on_the_clock).then(String::new), places: OnceCell::new() }
    }

    /// The answer of the question before, and an empty one for the next.
    pub fn take(&mut self) -> String {
        self.said.as_mut().map(std::mem::take).unwrap_or_default()
    }

    /// An answer of a form that no other method has.
    pub fn json(&mut self, value: impl FnOnce(&mut Writer)) -> Res<()> {
        let value = black_box(value);
        if let Some(said) = &mut self.said {
            said.push_str(&json(value));
        }
        Ok(())
    }

    pub fn nothing(&mut self) -> Res<()> {
        self.json(Writer::null)
    }

    pub fn unsaid(&mut self) -> Res<()> {
        if let Some(said) = &mut self.said {
            said.push_str("undefined");
        }
        Ok(())
    }

    /// What `Told` holds, by the method that is given.
    pub fn told<T>(&mut self, told: Told<T>, is: impl FnOnce(&mut Self, T) -> Res<()>) -> Res<()> {
        match told {
            Told::Is(value) => is(self, value),
            Told::Nothing => self.nothing(),
            Told::Unsaid => self.unsaid(),
        }
    }

    pub fn flag(&mut self, flag: bool) -> Res<()> {
        self.json(|line| line.boolean(flag))
    }

    /// `None` is `null`, here and in the methods below.
    pub fn text(&mut self, text: impl Into<Option<Text>>) -> Res<()> {
        let (run, text) = (self.cx.run, text.into());
        self.json(|line| match text {
            Some(text) => line.text(run.texts.get(text)),
            None => line.null(),
        })
    }

    pub fn files(&mut self, files: &[FileId]) -> Res<()> {
        let run = self.cx.run;
        self.json(|line| crate::dump::lines::files(run, line, files))
    }

    pub fn texts(&mut self, names: &[Text]) -> Res<()> {
        let run = self.cx.run;
        self.json(|line| texts(run, line, names.iter().copied()))
    }

    /// An object: `|record| record.text("factory", made.factory).number("depth", 2)`.
    pub fn record<T>(&mut self, found: Option<T>, fields: impl FnOnce(Record<'r, 'm>, T) -> Record<'r, 'm>) -> Res<()> {
        let run = self.cx.run;
        self.json(|line| match found {
            Some(found) => fields(Record::new(run), found).write(line),
            None => line.null(),
        })
    }

    pub fn link(&mut self, link: Option<Link>) -> Res<()> {
        let (cx, tell) = (self.cx, self.tell_link);
        self.json(|line| match link {
            Some(link) => Record::told(cx.run, &tell(cx, &link)).write(line),
            None => line.null(),
        })
    }

    /// An object with a link in it: `respelled` may write other fields into the link, `beside` writes those beside it.
    pub(crate) fn link_with(
        &mut self,
        link: &Link,
        respelled: impl FnOnce(Record<'r, 'm>) -> Record<'r, 'm>,
        beside: impl FnOnce(Record<'r, 'm>) -> Record<'r, 'm>,
    ) -> Res<()> {
        let (cx, tell) = (self.cx, self.tell_link);
        let link = respelled(Record::told(cx.run, &tell(cx, link)));
        self.json(|line| beside(Record::new(cx.run).with("link", |line| link.write(line))).write(line))
    }

    pub fn point(&mut self, point: Option<&Point>) -> Res<()> {
        let run = self.cx.run;
        self.json(|line| match point {
            Some(point) => members::record(run, point).write(line),
            None => line.null(),
        })
    }

    /// `{ typeName, typeFile }`
    pub fn type_ref(&mut self, found: Option<TypeRef>) -> Res<()> {
        self.record(found, |record, of| record.text("typeName", of.name).file("typeFile", of.file))
    }

    /// `{ file, symbol, line }`
    pub(crate) fn place(&mut self, found: Option<Hit>) -> Res<()> {
        self.record(found, |record, hit| record.file("file", hit.file).text("symbol", hit.symbol).number("line", hit.line))
    }

    /// Methods, each by its place.
    pub(crate) fn places(&mut self, found: &[Hit]) -> Res<()> {
        let run = self.cx.run;
        let place = |line: &mut Writer, hit: &Hit| Record::new(run).file("file", hit.file).text("symbol", hit.symbol).number("line", hit.line).write(line);
        self.json(|line| list(line, found, place))
    }

    /// `SymbolDef`
    pub fn definition(&mut self, def: SymbolDef) -> Res<()> {
        let cx = self.cx;
        self.json(|line| symbols::definition_with(cx.run, line, &def, cx.rest_of(def)))
    }

    /// `{ file, def }`
    pub fn definition_in(&mut self, found: Option<(FileId, SymbolDef)>) -> Res<()> {
        let cx = self.cx;
        self.json(|line| match found {
            Some(found) => definition_in(cx, line, found),
            None => line.null(),
        })
    }

    /// `Array<{ file, def }>`
    pub fn definitions_in(&mut self, found: &[(FileId, SymbolDef)]) -> Res<()> {
        let cx = self.cx;
        self.json(|line| list(line, found, |line, one| definition_in(cx, line, *one)))
    }

    /// Calls out of the list that is parameter `of`.
    pub fn calls<'c>(&mut self, asked: Params, of: usize, found: impl IntoIterator<Item = &'c CallInfo>) -> Res<()> {
        let (all, caller) = (asked.calls(of), asked.caller(of));
        let place = |call: &CallInfo| all.iter().position(|one| std::ptr::eq(one, call)).expect("a call of the list");
        self.json(|line| list(line, found, |line, call| at(line, &format!("{caller}.calls.{}", place(call)))))
    }

    /// `ChainSegment[]`
    pub fn chain(&mut self, chain: Option<&[Segment]>) -> Res<()> {
        let run = self.cx.run;
        let segment = |line: &mut Writer, of: &Segment| {
            let record = Record::new(run).text("name", of.name).said("call", of.call).flag("ctor", of.ctor).flag("index", of.index);
            record.text("args", of.args).write(line);
        };
        self.json(|line| match chain {
            Some(chain) => list(line, chain, segment),
            None => line.null(),
        })
    }

    /// `Array<{ holder, binding }>`: the analysis and a binding of its module.
    pub fn bindings(&mut self, found: &[(FileId, &ModuleBindingInfo)]) -> Res<()> {
        let run = self.cx.run;
        let holder = |line: &mut Writer, file: FileId| {
            line.open(Kind::Object);
            line.key("$file");
            line.text(run.path(file));
            line.close(Kind::Object);
        };
        self.json(|line| {
            list(line, found, |line, (file, binding)| {
                let record = Record::new(run).with("binding", |line| Record::of(run, *binding).write(line));
                record.with("holder", |line| holder(line, *file)).write(line);
            });
        })
    }

    /// `Map<string, FunctionInfo[]>`
    pub fn functions_by_name<'f>(&mut self, rows: impl IntoIterator<Item = (Text, &'f [Id<FunctionInfo>])>) -> Res<()> {
        let cx = self.cx;
        let Some(said) = &mut self.said else {
            black_box(rows.into_iter().count());
            return Ok(());
        };
        let places = self.places.get_or_init(|| Places::of(cx.run));
        let rows = rows.into_iter().map(|(name, functions)| (cx.run.texts.get(name), functions));
        said.push_str(&json(|line| map(line, rows, |line, functions| list(line, functions, |line, one| at(line, &places.function(*one))))));
        Ok(())
    }

    /// The points that the function adds to the list of its caller that is parameter `of`.
    pub fn points(&mut self, asked: Params, of: usize, added: &[Point]) -> Res<()> {
        let run = self.cx.run;
        self.filled("points", asked, of, |line| list(line, added, |line, point| members::record(run, point).write(line)))
    }

    /// Whether the function set `value` of the `miss` that is parameter `of`.
    pub fn miss(&mut self, asked: Params, of: usize, value: bool) -> Res<()> {
        let run = self.cx.run;
        self.filled("miss", asked, of, |line| Record::new(run).said("value", value).write(line))
    }

    /// What `dealias` leaves in the `via` that is parameter `of`. The caller asks for the steps where that is `true`.
    pub fn via(&mut self, asked: Params, of: usize, (file, written, steps): (Option<FileId>, Option<Text>, &[Text])) -> Res<()> {
        let run = self.cx.run;
        let wants_steps = asked.flag_or_none(of) == Some(true);
        self.filled("via", asked, of, |line| {
            let record = Record::new(run).file("file", file).text("written", written);
            match wants_steps {
                true => record.with("steps", |line| texts(run, line, steps.iter().copied())),
                false => record,
            }
            .write(line);
        })
    }

    /// What the function fills for its caller, behind the answer. Nothing where the caller hands nothing over to be filled.
    fn filled(&mut self, name: &str, asked: Params, of: usize, value: impl FnOnce(&mut Writer)) -> Res<()> {
        let value = black_box(value);
        if let (Some(said), Some(_)) = (&mut self.said, asked.flag_or_none(of)) {
            let _ = write!(said, "\t{name} {}", json(value));
        }
        Ok(())
    }
}

fn definition_in(cx: Cx, line: &mut Writer, (file, def): (FileId, SymbolDef)) {
    line.open(Kind::Object);
    line.key("def");
    symbols::definition_with(cx.run, line, &def, cx.rest_of(def));
    line.key("file");
    line.text(cx.run.path(file));
    line.close(Kind::Object);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dump::questions::{question, Arg};
    use crate::tests::{with_run, Given};

    const FILES: [(&str, &str); 1] = [(
        "club.go",
        r#""functions":[{"name":"sign","line":2,"calls":[{"name":"pay","kind":"internal","target":null,"line":3},{"name":"greet","kind":"internal","target":null,"line":4}]},{"name":"sell","line":9}],"moduleBindings":[{"name":"kits","line":1,"type":"Kits"}]"#,
    )];

    /// What is written, and that nothing is on the clock.
    fn said(tell: impl Fn(Cx, &mut Answer) -> Res<()>) -> String {
        with_run(Given { files: &FILES, ..Given::default() }, |cx| {
            let link: TellLink =
                |cx, link| format!(r#"{{"targetFile":"{}","callName":"{}"}}"#, cx.run.path(link.target_file), cx.run.texts.get(link.call_name));
            let [written, timed] = [false, true].map(|on_the_clock| {
                let mut answer = Answer::new(cx, link, on_the_clock);
                tell(cx, &mut answer).expect("an answer");
                answer.take()
            });
            assert_eq!(timed, "");
            written
        })
    }

    #[test]
    fn values() {
        assert_eq!(said(|_, answer| answer.flag(true)), "true");
        assert_eq!(said(|_, answer| answer.text(None)), "null");
        assert_eq!(said(|cx, answer| answer.told(Told::Is(cx.run.texts.keep("Kit")), |answer, name| answer.text(name))), r#""Kit""#);
        assert_eq!(said(|_, answer| answer.told(Told::<Text>::Unsaid, |answer, name| answer.text(name))), "undefined");
        assert_eq!(said(|cx, answer| answer.files(&[cx.run.files()[0].file_path])), r#"["club.go"]"#);
        assert_eq!(said(|cx, answer| answer.texts(&[cx.run.texts.keep("Kit")])), r#"["Kit"]"#);
    }

    #[test]
    fn a_record_is_in_the_order_of_the_alphabet() {
        let place = r#"{"file":"club.go","line":3,"symbol":"sign"}"#;
        assert_eq!(said(|cx, answer| answer.place(Some((cx.run.files()[0].file_path, cx.run.texts.keep("sign"), 3).into()))), place);
        let of = |cx: Cx| TypeRef { name: cx.run.texts.keep("Kit"), file: cx.run.files()[0].file_path };
        assert_eq!(said(|cx, answer| answer.type_ref(Some(of(cx)))), r#"{"typeFile":"club.go","typeName":"Kit"}"#);
        assert_eq!(said(|_, answer| answer.record(Some(2), |record, depth| record.number("depth", depth))), r#"{"depth":2}"#);
        assert_eq!(said(|_, answer| answer.place(None)), "null");
    }

    #[test]
    fn a_definition_is_told_with_its_file() {
        let made = |cx: Cx| {
            let file = cx.run.files()[0].file_path;
            (file, *cx.tables.symbols.get(file, cx.run.texts.keep("sell")).expect("a definition"))
        };
        let sell = r#"{"endLine":0,"line":9,"name":"sell","returnType":null}"#;
        assert_eq!(said(|cx, answer| answer.definition(made(cx).1)), sell);
        assert_eq!(said(|cx, answer| answer.definition_in(Some(made(cx)))), format!(r#"{{"def":{sell},"file":"club.go"}}"#));
        assert_eq!(said(|cx, answer| answer.definitions_in(&[made(cx)])), format!(r#"[{{"def":{sell},"file":"club.go"}}]"#));
    }

    #[test]
    fn a_record_of_the_input_is_told_by_its_place() {
        let calls = |cx: Cx, answer: &mut Answer| {
            let all = cx.run.files()[0].functions.of(cx.run.model())[0].calls.of(cx.run.model());
            let caller = model::recording::CallerPlace { file: 0, of: model::recording::Caller::Function(0) };
            answer.calls(Params(&[Arg::Calls(caller, all)]), 0, &all[1..])
        };
        assert_eq!(said(calls), r#"[{"$at":"0.functions.0.calls.1"}]"#);
        let functions = |cx: Cx, answer: &mut Answer| {
            let ids: Vec<Id<FunctionInfo>> = cx.run.files()[0].functions.ids().collect();
            answer.functions_by_name([(cx.run.texts.keep("sell"), &ids[1..])])
        };
        assert_eq!(said(functions), r#"{"$map":[["sell",[{"$at":"0.functions.1"}]]]}"#);
    }

    #[test]
    fn what_is_filled_stands_behind_the_answer() {
        let point = |asked: usize| {
            move |cx: Cx, answer: &mut Answer| {
                let [kit, badge, club] = ["Kit", "badge", "Club"].map(|name| cx.run.texts.keep(name));
                let point = Point::of_type(kit, None, badge, club);
                answer.point(None)?;
                answer.points(Params(&[Arg::Flag(true), Arg::Unsaid]), asked, &[point])
            }
        };
        assert_eq!(said(point(1)), "null", "the caller has no list");
        assert_eq!(said(point(0)), "null\tpoints [{\"consumer\":\"Club\",\"member\":\"badge\",\"typeFile\":null,\"typeName\":\"Kit\"}]");
        assert_eq!(said(|_, answer| answer.miss(Params(&[Arg::Flag(true)]), 0, true)), "\tmiss {\"value\":true}");
        let via = |steps: bool| move |cx: Cx, answer: &mut Answer| answer.via(Params(&[Arg::Flag(steps)]), 0, (None, Some(cx.run.texts.keep("[]Kit")), &[]));
        assert_eq!(said(via(true)), "\tvia {\"steps\":[],\"written\":\"[]Kit\"}");
        assert_eq!(said(via(false)), "\tvia {\"written\":\"[]Kit\"}");
    }

    #[test]
    fn a_chain_has_its_steps() {
        let chain = |cx: Cx, answer: &mut Answer| {
            let [club, sign, player] = ["club", "sign", "player"].map(|text| cx.run.texts.keep(text));
            let club = Segment { name: club, call: false, ctor: false, index: false, args: None };
            answer.chain(Some(&[club, Segment { name: sign, call: true, args: Some(player), ..club }]))
        };
        assert_eq!(said(chain), r#"[{"call":false,"name":"club"},{"args":"player","call":true,"name":"sign"}]"#);
    }

    #[test]
    fn a_binding_is_told_with_the_file_that_holds_it() {
        let bindings = |cx: Cx, answer: &mut Answer| {
            let file = &cx.run.files()[0];
            answer.bindings(&[(file.file_path, &file.module_bindings(cx.run.model()).expect("some").of(cx.run.model())[0])])
        };
        assert_eq!(said(bindings), r#"[{"binding":{"exported":false,"line":1,"name":"kits","type":"Kits"},"holder":{"$file":"club.go"}}]"#);
    }

    #[test]
    fn a_function_that_is_not_ported_has_no_question() {
        assert!(question("typeOfPlayer").is_none());
    }
}
