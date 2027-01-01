//! The scripts of an Aura component: `aura/clubList/clubListController.js`, with a helper and a renderer beside it. Each is one
//! object in parentheses, which no declaration names. It is read as `var clubListController = { … };`, so that its members are
//! functions with a name.
//!
//! What a script asks for by name becomes a call with a target that no file has: `component.get("c.saveClub")` is
//! `aura-action:saveClub`, `component.getEvent("clubSelected")` is `aura-event:clubSelected`, `$A.get("e.c:leagueRefreshed")` is
//! `aura-app-event:leagueRefreshed`, and `helper.save()` is `aura-helper:save`.

use file_core::{without_comments, File};
use js_regex::{js_regex, units, JsRegex, Match};
use lookup::LookupSet;
use model::is_space;

use crate::prepare::{Outcome, Prepared};
use crate::records::{Analysis, Call, Function, Kind};
use crate::shared::text_scan::LineStarts;

// port: src/extractors/plugins/javascript/aura-controllers.ts#auraScriptPreprocess@e65b98d11b55
// port: src/extractors/plugins/javascript/aura-controllers.ts#AURA_SCRIPT@681e3010c0c5
pub fn aura_script_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    let script = js_regex!(r"^((?:.*\/)?aura\/([^/]+)\/)\2(Controller|Helper|Renderer)\.js$").exec(file.path, 0)?;
    let part = script.get(3)?;
    let name = [script.get(2)?, part].concat();
    let text = declared_object(file.text, &name)?;
    let finish: crate::prepare::Finish = Box::new(move |analysis, index| add_calls(analysis, index.file.text, part == "Helper", &name));
    Some(Outcome::Read(Prepared { finish: vec![finish], ..Prepared::new(text, "javascript") }))
}

/// The object as the value of a variable. Nothing of it changes its line.
///
// port: src/extractors/plugins/javascript/aura-controllers.ts#swapWrapper@67f93dca1878
fn declared_object(text: &str, name: &str) -> Option<String> {
    let blank = without_comments(text, b"\"'`");
    js_regex!(r"^\s*\(\s*\{").exec(&*blank, 0)?;
    let (open, close) = (blank.find('(')?, blank.rfind(')')?);
    let is_end = blank[close + 1..].chars().all(|c| c == ';' || is_space(c));
    is_end.then(|| [&text[..open], "var ", name, " = ", &text[open + 1..close], " ", &text[close + 1..]].concat())
}

/// The shortest function that holds a line, the first of those.
///
// port: src/extractors/plugins/javascript/aura-controllers.ts#innermost@60ffd69e3fe5
fn innermost<'a, 't>(functions: &'a mut [Function<'t>], line: u32) -> Option<&'a mut Function<'t>> {
    functions.iter_mut().filter(|function| function.line <= line && line <= function.end_line).min_by_key(|function| function.end_line - function.line)
}

// port: src/extractors/plugins/javascript/aura-controllers.ts#addActionCalls@f7a1c303129e
// port: src/extractors/plugins/javascript/aura-controllers.ts#AURA_ACTION_TARGET@a30ae2470d1e
// port: src/extractors/plugins/javascript/aura-controllers.ts#AURA_HELPER_TARGET@ea223487e4a1
// port: src/extractors/plugins/javascript/aura-controllers.ts#AURA_EVENT_TARGET@3090c52bd3b5
// port: src/extractors/plugins/javascript/aura-controllers.ts#AURA_APP_EVENT_TARGET@cc5dd018dd04
// port: src/extractors/plugins/javascript/aura-controllers.ts#ACTION@647e32621461
// port: src/extractors/plugins/javascript/aura-controllers.ts#COMPONENT_EVENT@43b6eba6e427
// port: src/extractors/plugins/javascript/aura-controllers.ts#APP_EVENT@da65ecb2da67
fn add_calls(analysis: &mut Analysis, text: &str, is_helper: bool, name: &str) {
    let own: LookupSet<String> = analysis.functions.iter().map(|function| function.name.to_string()).collect();
    for call in analysis.functions.iter_mut().flat_map(|function| function.calls.iter_mut()) {
        let found = js_regex!(r"^(helper|this)\.([A-Za-z_]\w*)$").exec(&*call.name, 0).and_then(|found| Some((found.get(1)?, found.get(2)?)));
        let Some((receiver, member)) = found else { continue };
        if receiver == "helper" || is_helper && own.contains(&format!("{name}.{member}")) {
            let target = format!("aura-helper:{member}");
            (call.kind, call.target) = (Kind::CrossFile, Some(target.into()));
        }
    }
    let blank = without_comments(text, b"\"'`");
    let lines = LineStarts::of(text);
    let mut state = |pattern: &JsRegex, before: &str, target: &str| {
        for found in pattern.match_all(&*blank) {
            add_call(analysis, text, &lines, &found, before, target);
        }
    };
    state(js_regex!(r#"\.get\(\s*(["'])c\.([A-Za-z_]\w*)\1\s*\)"#, "g"), "c.", "aura-action:");
    state(js_regex!(r#"\.getEvent\(\s*(["'])([A-Za-z_]\w*)\1\s*\)"#, "g"), "fire:", "aura-event:");
    state(js_regex!(r#"\$A\s*\.\s*get\(\s*(["'])e\.(?:[A-Za-z_]\w*:)?([A-Za-z_]\w*)\1\s*\)"#, "g"), "fire:e.", "aura-app-event:");
}

fn add_call(analysis: &mut Analysis, text: &str, lines: &LineStarts, found: &Match, before: &str, target: &str) {
    let line = lines.line(found.start());
    let Some(function) = innermost(&mut analysis.functions, line) else { return };
    let name = found.get(2).unwrap_or_default();
    function.calls.push(Call {
        name: [before, name].concat().into(),
        kind: Kind::CrossFile,
        target: Some([target, name].concat().into()),
        line,
        column: Some(units(&text[lines.start(line).unwrap_or(0)..found.start()]) as u32),
        argument_count: Some(1),
        confidence: Some("EXTRACTED"),
        ..Call::default()
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_object_of_a_script_gets_a_name() {
        let read = |text, path| {
            let outcome = aura_script_preprocess(&File { text, path, ..File::default() });
            outcome.map(|outcome| match outcome {
                Outcome::Read(prepared) => prepared.text,
                _ => String::new(),
            })
        };
        let script = "/* ( */\n({\n  kick: function (cmp) {} // é )\n}) ;\n// end\n";
        assert_eq!(
            read(script, "app/aura/club/clubHelper.js").as_deref(),
            Some("/* ( */\nvar clubHelper = {\n  kick: function (cmp) {} // é )\n}  ;\n// end\n")
        );
        for (text, path) in [
            (script, "aura/club/matchHelper.js"),
            (script, "aura/club/club.js"),
            (script, "lwc/club/clubHelper.js"),
            ("kick({})", "aura/a/aHelper.js"),
            ("({", "aura/a/aHelper.js"),
        ] {
            assert_eq!(read(text, path), None);
        }
    }

    fn function(name: &'static str, line: u32, end_line: u32, calls: &[&'static str]) -> Function<'static> {
        let calls: Vec<_> = calls.iter().map(|name| Call { name: (*name).into(), line, ..Call::default() }).collect();
        Function { name: name.into(), line, end_line, calls: calls.into(), ..Function::default() }
    }

    fn calls(text: &str, is_helper: bool) -> Vec<String> {
        let functions =
            vec![function("clubHelper.kick", 2, 9, &["helper.save", "this.kick", "this.other", "helper.a.b", "save"]), function("clubHelper.pass", 3, 4, &[])];
        let mut analysis = Analysis { functions, ..Analysis::default() };
        add_calls(&mut analysis, text, is_helper, "clubHelper");
        analysis
            .functions
            .iter()
            .flat_map(|function| {
                function
                    .calls
                    .iter()
                    .map(|call| format!("{} {}:{} {}", function.name, call.line, call.column.unwrap_or(99), call.target.as_deref().unwrap_or(&call.name)))
            })
            .collect()
    }

    #[test]
    fn what_a_script_asks_for_by_name_is_a_call() {
        let text =
            "\n é🏆.get('c.saveClub')\n$A.get(\"e.c:leagueRefreshed\"); cmp.getEvent( 'clubSelected' )\n // x.get('c.none')\n\n\n\n\n\ncmp.get('c.outside')";
        let own = |last: &str| vec!["clubHelper.kick 2:99 aura-helper:save".to_string(), format!("clubHelper.kick 2:99 {last}")];
        let rest = [
            "clubHelper.kick 2:99 this.other",
            "clubHelper.kick 2:99 helper.a.b",
            "clubHelper.kick 2:99 save",
            "clubHelper.kick 2:4 aura-action:saveClub",
            "clubHelper.pass 3:34 aura-event:clubSelected",
            "clubHelper.pass 3:0 aura-app-event:leagueRefreshed",
        ];
        assert_eq!(calls(text, true), [own("aura-helper:kick"), rest.map(String::from).to_vec()].concat());
        assert_eq!(calls(text, false), [own("this.kick"), rest.map(String::from).to_vec()].concat());
    }
}
