//! A link and a need as the TypeScript has them, with every field that is written.

use super::lines::{json, list, Record};
use crate::classes::Hit;
use crate::tail::{HandedNeed, NeedSite};
use crate::{Cx, Link};
use model::{FileId, Kind, Num, Value, Writer};

impl Link {
    /// The link as JSON: its keys in the order of the alphabet, a field that is absent left out, a flag only where it is `true`.
    pub fn spelled(&self, cx: Cx) -> String {
        let (run, calls) = (cx.run, &cx.caches.calls);
        let place = |line: &mut Writer, (file, at): (FileId, u32)| Record::new(run).file("file", file).number("line", at).write(line);
        let mut link = Record::new(run)
            .file("sourceFile", self.source_file)
            .text("sourceSymbol", self.source_symbol)
            .number("sourceLine", self.source_line)
            .text("callName", self.call_name)
            .file("targetFile", self.target_file)
            .text("targetSymbol", self.target_symbol)
            .number("targetLine", self.target_line)
            .with("strategy", |line| self.strategy.write(line, run.model()))
            .with("relation", |line| self.relation.write(line, run.model()))
            .number("sourceColumn", self.source_column.map(Num::get))
            .number("targetColumn", self.target_column.map(Num::get))
            .text("viaType", self.via_type)
            .file("viaTypeFile", self.via_type_file)
            .text("viaMacro", self.via_macro)
            .flag("declared", self.declared)
            .flag("chosen", self.chosen)
            .flag("entry", self.entry)
            .flag("jump", self.jump)
            .flag("ownInstance", self.own_instance)
            .flag("navigational", self.navigational)
            .flag("overload", self.overload)
            .number("overloadsFit", self.overloads_fit.map(Num::get))
            .text("decorator", self.decorator)
            .text("twin", self.twin)
            .number("handed", self.handed_need());
        if self.resolved_by_text {
            link = link.with("resolvedBy", |line| line.text("text"));
        }
        if let Some(confidence) = self.confidence {
            link = link.with("confidence", |line| confidence.write(line, run.model()));
        }
        if let Some(usages) = self.via_usage {
            link = link.with("viaUsage", |line| {
                list(line, calls.usages_of(usages).iter(), |line, usage| {
                    let of = Record::new(run).file("file", usage.file).number("line", usage.line);
                    let through = |line: &mut Writer| list(line, usage.through.iter().copied(), place);
                    if usage.through.is_empty() { of } else { of.with("through", through) }.write(line);
                });
            });
        }
        if let Some(types) = self.type_args {
            link = link.with("typeArgs", |line| {
                list(line, calls.type_arguments_of(types).iter(), |line, of| match of {
                    Some(of) => line.text(run.texts.get(*of)),
                    None => line.null(),
                });
            });
        }
        if let Some(columns) = self.call_columns {
            link = link.with("callColumns", |line| list(line, calls.columns_of(columns).iter(), |line, column| line.whole((*column).into())));
        }
        if let Some(others) = self.also_at {
            link = link.with("alsoAt", |line| {
                list(line, calls.also_at_of(others), |line, call| {
                    let of = Record::new(run).number("line", call.line).number("column", call.column.map(Num::get));
                    match call.confidence {
                        Some(confidence) => of.with("confidence", |line| confidence.write(line, run.model())),
                        None => of,
                    }
                    .write(line);
                });
            });
        }
        json(|line| link.write(line))
    }
}

impl HandedNeed {
    /// The need as JSON: its keys in the order of the alphabet, its sites as they came.
    pub fn spelled(&self, cx: Cx) -> String {
        let run = cx.run;
        let sites = |line: &mut Writer| {
            line.open(Kind::Object);
            for (at, hands) in &self.sites {
                line.key(&format!("{}\0{}\0{}", run.path(at.file), at.line, run.texts.get(at.call)));
                match hands {
                    NeedSite::Hands => line.text("hands"),
                    NeedSite::Other => line.text("other"),
                    NeedSite::Need(of) => line.whole((*of).into()),
                }
            }
            line.close(Kind::Object);
        };
        let Hit { file, symbol, line: at } = self.owner;
        let owner = |line: &mut Writer| Record::new(run).file("file", file).text("symbol", symbol).number("line", at).write(line);
        let need = Record::new(run).number("id", self.id).number("inSolve", self.in_solve).with("owner", owner).with("sites", sites);
        json(|line| need.flag("unknown", self.unknown).write(line))
    }
}

#[cfg(test)]
mod tests {
    use crate::tail::{CallSiteKey, HandedNeed, NeedSite};
    use crate::tests::{with_run, Given};
    use crate::{AlsoCall, Link, Usage};
    use model::{Confidence, Num};
    use std::rc::Rc;

    #[test]
    fn a_link_says_what_is_written_and_nothing_else() {
        with_run(Given { files: &[("src/club.ts", ""), ("src/kit.ts", "")], ..Given::default() }, |cx| {
            let [club, kit] = ["src/club.ts", "src/kit.ts"].map(|path| cx.file_of(path));
            let link = Link { source_symbol: cx.name("play"), target_file: kit, target_symbol: cx.name("wash"), target_line: 4, ..Link::blank(club) };
            let plain = concat!(
                r#"{"callName":"","relation":"calls","sourceFile":"src/club.ts","sourceLine":0,"sourceSymbol":"play","#,
                r#""strategy":"direct","targetFile":"src/kit.ts","targetLine":4,"targetSymbol":"wash"}"#
            );
            assert_eq!(link.spelled(cx), plain);
        });
    }

    #[test]
    fn the_lists_of_a_link_are_written_with_it() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let (file, calls) = (cx.file_of("src/club.ts"), &cx.caches.calls);
            let others = calls.keep_also_at(vec![AlsoCall { line: 3, column: Num::new(0), confidence: Some(Confidence::Inferred) }]);
            let link = Link {
                navigational: true,
                via_usage: Some(calls.keep_usages(Rc::new([Usage { file, line: 7, through: vec![(file, 9)] }, Usage { file, line: 8, through: vec![] }]))),
                type_args: Some(calls.keep_type_arguments(Rc::new([Some(cx.name("Club")), None]))),
                call_columns: Some(calls.keep_columns(&[4, 19])),
                also_at: Some(others),
                resolved_by_text: true,
                ..Link::blank(file).with_handed(0)
            };
            calls.add_also_at(others, [AlsoCall { line: 5, column: None, confidence: None }]);
            let told = link.spelled(cx);
            for field in [
                r#""alsoAt":[{"column":0,"confidence":"INFERRED","line":3},{"line":5}]"#,
                r#""callColumns":[4,19]"#,
                r#""handed":0"#,
                r#""navigational":true"#,
                r#""resolvedBy":"text""#,
                r#""typeArgs":["Club",null]"#,
                r#""viaUsage":[{"file":"src/club.ts","line":7,"through":[{"file":"src/club.ts","line":9}]},{"file":"src/club.ts","line":8}]"#,
            ] {
                assert!(told.contains(field), "{field} in {told}");
            }
        });
    }
    #[test]
    fn a_need_says_what_each_call_hands() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let file = cx.file_of("src/club.ts");
            let at = |line| CallSiteKey { file, line, call: cx.name("save") };
            let sites = vec![(at(9), NeedSite::Hands), (at(3), NeedSite::Need(0)), (at(5), NeedSite::Other)];
            let need = HandedNeed { id: 2, in_solve: 0, owner: (file, cx.name("run"), 1).into(), sites, unknown: true };
            let told = concat!(
                r#"{"id":2,"inSolve":0,"owner":{"file":"src/club.ts","line":1,"symbol":"run"},"sites":{"src/club.ts\u00009\u0000save":"hands","#,
                r#""src/club.ts\u00003\u0000save":0,"src/club.ts\u00005\u0000save":"other"},"unknown":true}"#
            );
            assert_eq!(need.spelled(cx), told);
        });
    }
}
