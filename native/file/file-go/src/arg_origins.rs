//! Where the arguments of a call come from: `Load(ctx, clubID)` with a `clubID` that a route's parameter is.

use std::borrow::Cow;

use file_program::{ArgumentOrigin, ArgumentSource, Call, Function, Origin, Param};
use js_regex::{built, js_regex, JsRegex};
use model::{is_word_byte, trim};

use crate::conditions::{condition, pairs_of};
use crate::functions::GoFunction;
use crate::scope::{close_at, is_name, split_args, string_literal, Found, Scope};
use crate::text::Text;

/// A literal of a type, with what fills it.
///
// port: src/extractors/plugins/go/arg-origins.ts#COMPOSITE@4f9099a4f72b
fn filled(value: &str) -> Option<&str> {
    if !value.ends_with('}') {
        return None;
    }
    js_regex!(r"^&?[A-Za-z_][\w.]*\s*\{([\s\S]*)\}$").first_group(value)
}

/// Whether a statement can compare a column with a parameter of a type. What a handler works with is no value, and the
/// fields of another package's struct are followed each for itself.
///
// port: src/extractors/plugins/go/arg-origins.ts#scalarParam@94d1b067ab2a
// port: src/extractors/plugins/go/arg-origins.ts#PLUMBING@df720c6f996e
fn is_scalar(of: Option<&str>) -> bool {
    let Some(of) = of.filter(|of| !of.is_empty()) else { return true };
    if js_regex!(r"Context$|ResponseWriter$|Session$|Engine$|(?:^|\.)(?:DB|Tx)$|^\*?http\.Request$|^\*?testing\.|Logger$").test(of) {
        return false;
    }
    let mut bare = of;
    while let Some(rest) = bare.strip_prefix("[]").or_else(|| bare.strip_prefix('*')).or_else(|| bare.strip_prefix("...")) {
        bare = rest;
    }
    !js_regex!(r"^[a-z_]\w*\.[A-Z]").test(bare) || js_regex!(r"^(?:uuid\.UUID|time\.Time|sql\.Null\w+)$").test(bare)
}

/// The place of the `(` that calls a name which ends at a place, type arguments between them: `load[Club](`.
fn opened(text: &str, end: usize) -> Option<usize> {
    built!(JsRegex::new(r"\s*(?:\[[^\]\n]*\]\s*)?\(", "y")).exec(text, end).map(|found| found.end() - 1)
}

/// The arguments of the call of a name on a line, which may go on for some lines.
///
// port: src/extractors/plugins/go/arg-origins.ts#callArgsAt@b005f61608da
fn arguments<'t>(text: &Text<'t>, row: usize, name: &str, end: usize) -> Option<Vec<&'t str>> {
    if row > end {
        return None;
    }
    let plain: Cow<str> = if name.contains("()") { name.replace("()", "").into() } else { name.into() };
    let leaf = plain.rsplit('.').next().unwrap_or_default();
    let line = text.cut.row(row);
    let begins = leaf.bytes().next().is_some_and(is_word_byte);
    let is_apart = |at: usize| (at > 0 && is_word_byte(line.as_bytes()[at - 1])) != begins;
    let places: Vec<usize> = line.match_indices(leaf).map(|(at, _)| at).filter(|at| is_apart(*at)).collect();
    // On the line itself nearly always, and what it is handed ends there as well.
    if let Some(open) = places.iter().find_map(|at| opened(line, at + leaf.len())) {
        if let Some(close) = close_at(line, open) {
            return Some(split_args(&line[open + 1..close]));
        }
    }
    let rows = text.cut.rows(row, (end + 1).min(row + 30)).0;
    let open = places.iter().find_map(|at| opened(rows, at + leaf.len()))?;
    Some(split_args(&rows[open + 1..close_at(rows, open)?]))
}

/// The lines behind that of a call where the function calls the same name again.
///
// port: src/extractors/plugins/go/arg-origins.ts#laterSites@e8aafb1618a4
fn later_sites(text: &Text, name: &str, line: u32, end: usize) -> Vec<usize> {
    let calls = |line: &str| {
        let is_apart = |at: usize| at == 0 || !(is_word_byte(line.as_bytes()[at - 1]) || line.as_bytes()[at - 1] == b'.');
        line.match_indices(name).any(|(at, _)| is_apart(at) && opened(line, at + name.len()).is_some())
    };
    (line as usize..(end + 1).min(text.count())).filter(|row| calls(text.cut.rows(*row, row + 1).0)).collect()
}

/// What an argument is that is handed on beside an API and is no string: a parameter, what a method of its result gives, or
/// a function that makes a value of a type.
///
// port: src/extractors/plugins/go/arg-origins.ts#registrarArgSource@415ec6346c50
// port: src/extractors/plugins/go/arg-origins.ts#FUNC_BUILDS@3580e600b72c
// port: src/extractors/plugins/go/arg-origins.ts#READ_OFF_CALL@0c37667357bb
fn source<'t>(argument: &'t str, params: &[Param], scope: &Scope<'_, 't>, row: usize) -> Option<ArgumentSource<'t>> {
    let param = |name: &str| params.iter().position(|param| param.name == name).map(|index| index as u32);
    if !is_name(argument) {
        let builds = js_regex!(r"^func\s*\(\s*\)[^{]*\{\s*return\s+&?([A-Za-z_][\w.]*)\s*\{[^{}]*\}\s*\}$").first_group(argument)?;
        return Some(ArgumentSource { builds: Some(builds.into()), ..ArgumentSource::default() });
    }
    if scope.is_changed(argument, Some(row), None) {
        return None;
    }
    if let Some(index) = param(argument) {
        return (!scope.writes(argument, None, Some(row))).then(|| ArgumentSource { param: Some(index), ..ArgumentSource::default() });
    }
    let [value] = scope.values_before(argument, row)[..] else { return None };
    let read = js_regex!(r"^([A-Za-z_]\w*)\(\s*\)\.([A-Za-z_]\w*)\(\s*\)$").exec(value, 0)?;
    let index = param(read.get(1)?)?;
    (!scope.writes(read.get(1)?, None, Some(row))).then(|| ArgumentSource {
        param: Some(index),
        method: read.get(2).map(Cow::Borrowed),
        ..ArgumentSource::default()
    })
}

/// The function that holds a line.
fn around<'a, 't>(functions: &'a [GoFunction<'t>], row: usize) -> Option<&'a GoFunction<'t>> {
    let last = functions.partition_point(|function| function.start <= row).checked_sub(1)?;
    functions.get(last).filter(|function| row <= function.end)
}

/// Tells of each call of a function where its arguments come from.
///
// port: src/extractors/plugins/go/arg-origins.ts#addArgOrigins@1c487990a7b2
// port: src/extractors/plugins/go/arg-origins.ts#withGoArgOrigins@da24a60ab373
// port: src/extractors/plugins/go/arg-origins.ts#withGoArgOriginsInClasses@8cada62f272b
pub fn add<'t>(function: &mut Function<'t>, text: &Text<'t>, functions: &[GoFunction<'t>]) {
    let Some(lines) = around(functions, (function.line as usize).wrapping_sub(1)) else { return };
    let Function { calls, params, .. } = function;
    let apis: Vec<&str> = params.iter().filter(|param| param.of.as_deref().is_some_and(|of| trim(of) == "huma.API")).map(|param| &*param.name).collect();
    let mut scope = None;
    for call in &mut calls.list {
        let row = call.line as usize - 1;
        let Some(arguments) = arguments(text, row, &call.name, lines.end) else { continue };
        if !(1..=12).contains(&arguments.len()) {
            continue;
        }
        let scope: &Scope = scope.get_or_insert_with(|| Scope::new(text, lines));
        let mut origins = of_call(call, &arguments, params, scope);
        if arguments.iter().any(|argument| apis.contains(argument)) {
            let sources = of_registrar(call, &arguments, params, &apis, scope, text, &mut origins);
            if !sources.is_empty() {
                call.facts_mut().argument_sources = sources;
            }
        }
        if !origins.is_empty() {
            call.argument_origins = origins;
        }
    }
}

fn of_call<'t>(call: &Call<'t>, arguments: &[&'t str], params: &[Param], scope: &Scope<'_, 't>) -> Vec<ArgumentOrigin<'t>> {
    let row = call.line as usize - 1;
    let mut all: Vec<ArgumentOrigin> = Vec::new();
    // Only what a statement can compare a column with, or a struct of the package whose fields it can.
    let kept = |value: &'t str| -> Option<Found<'t>> {
        let (origin, transform) = scope.origin(value, row)?;
        let of = origin.index.and_then(|index| params.get(index as usize)).and_then(|param| param.of.as_deref());
        (origin.kind != "literal" && (!origin.kind.starts_with("param") || is_scalar(of))).then_some((origin, transform))
    };
    let of_field = |value: &'t str| kept(value).filter(|(origin, _)| origin.kind != "receiver");
    // The callee works on the same object.
    if let Some(receiver) = scope.receiver {
        let member = call.name.strip_prefix(receiver).and_then(|rest| rest.strip_prefix('.'));
        if member.is_some_and(|member| !member.contains('.')) && !scope.writes(receiver, None, Some(row)) {
            all.push(ArgumentOrigin { index: -1, origin: Origin { kind: "receiver", ..Origin::default() }, ..ArgumentOrigin::default() });
        }
    }
    for (index, argument) in arguments.iter().enumerate() {
        let index = index as i32;
        if let Some(pairs) = condition(argument, scope, row).filter(|pairs| !pairs.is_empty()) {
            for pair in pairs {
                let is_new = !all.iter().any(|known| known.index == index && known.field.as_ref() == Some(&pair.field));
                if let Some((origin, transform)) = of_field(pair.value).filter(|_| is_new) {
                    all.push(ArgumentOrigin { index, field: Some(pair.field), origin, transform });
                }
            }
            continue;
        }
        if argument.ends_with("...") {
            continue;
        }
        // A literal, or a name that is given one before the call: each of its fields is a value.
        let is_local = is_name(argument) && Some(*argument) != scope.receiver && scope.param(argument).is_none();
        let given = if is_local { scope.values_before(argument, row) } else { Vec::new() };
        let of_local = if let [value] = given[..] { filled(value) } else { None };
        if let Some(body) = of_local.or_else(|| filled(argument)) {
            let rewritten = if of_local.is_some() { scope.written_fields(argument, row) } else { Vec::new() };
            for pair in pairs_of(body, false, None).into_iter().filter(|pair| !rewritten.contains(&&*pair.field)) {
                if let Some((origin, transform)) = of_field(pair.value) {
                    all.push(ArgumentOrigin { index, field: Some(pair.field), origin, transform });
                }
            }
            continue;
        }
        if let Some((origin, transform)) = kept(argument) {
            all.push(ArgumentOrigin { index, field: None, origin, transform });
        }
    }
    all
}

/// What a call hands on beside the API that its function was given: strings, which fill the routes that the callee registers,
/// and what is told of the others. A later call of the same name says what it hands on as well, with its line.
fn of_registrar<'t>(
    call: &Call<'t>,
    arguments: &[&'t str],
    params: &[Param],
    apis: &[&str],
    scope: &Scope<'_, 't>,
    text: &Text<'t>,
    origins: &mut Vec<ArgumentOrigin<'t>>,
) -> Vec<ArgumentSource<'t>> {
    let mut all = Vec::new();
    for (index, argument) in arguments.iter().enumerate() {
        match string_literal(argument) {
            Some(value) if !origins.iter().any(|origin| origin.index == index as i32) => {
                let origin = Origin { kind: "literal", value: Some(value.into()), ..Origin::default() };
                origins.push(ArgumentOrigin { index: index as i32, origin, ..ArgumentOrigin::default() });
            }
            None if !apis.contains(argument) => {
                all.extend(source(argument, params, scope, call.line as usize - 1).map(|source| ArgumentSource { index: index as u32, ..source }));
            }
            _ => {}
        }
    }
    for row in later_sites(text, &call.name, call.line, scope.function.end) {
        let line = Some(row as u32 + 1);
        let more = self::arguments(text, row, &call.name, scope.function.end).unwrap_or_default();
        if more.is_empty() {
            all.extend((0..arguments.len()).map(|index| ArgumentSource { index: index as u32, line, ..ArgumentSource::default() }));
        }
        for (index, argument) in more.into_iter().enumerate() {
            let told = match string_literal(argument) {
                Some(value) => Some(ArgumentSource { literal: Some(value.into()), ..ArgumentSource::default() }),
                None if apis.contains(&argument) => None,
                None => source(argument, params, scope, row),
            };
            all.push(ArgumentSource { index: index as u32, line, ..told.unwrap_or_default() });
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions::functions;
    use crate::testkit::{record, with_text};

    /// The JSON of what the calls of the first function are told, behind their places.
    fn told(source: &str, calls: &[(&'static str, u32)]) -> Vec<String> {
        with_text(source, |text| {
            let all = functions(text.forms);
            let signature = crate::signature::signature(text.forms, 0, None).unwrap();
            let mut function = Function::new("Kick", 1, text.count() as u32);
            function.params = crate::signature::grouped_params(&signature.params);
            function.calls.list = calls.iter().map(|(name, line)| Call::new(*name, *line, 0)).collect();
            add(&mut function, text, &all);
            function.calls.iter().map(|call| record(call).split_once("\"column\":0").unwrap().1.trim_matches([',', '}']).to_string()).collect()
        })
    }

    #[test]
    fn an_argument_has_an_origin() {
        let source = "func (c *Club) Kick(s *Session, id int, m league.Match) {\n\tc.load(s, id, m, c)\n\tx := &Match{ID: id, Name: c.Name}\n\tx.Name = \"a\"\n\tsave(x, \"b\")\n\tsave[int](\n\t\tm.ID,\n\t)\n}";
        assert_eq!(
            told(source, &[("c.load", 2), ("save", 5), ("save", 6), ("gone", 6)]),
            [
                r#""argOrigins":[{"index":-1,"origin":{"kind":"receiver"}},{"index":1,"origin":{"kind":"param","name":"id","index":1}},{"index":3,"origin":{"kind":"receiver"}}]"#,
                r#""argOrigins":[{"index":0,"field":"ID","origin":{"kind":"param","name":"id","index":1}}]"#,
                "",
                "",
            ]
        );
        assert_eq!(
            told("func Kick(id string) {\n\tfind(builder.Eq{\"a\": id, \"b\": int(id)})\n\tb().C(id)\n}", &[("find", 2), ("b().C", 3)]),
            [
                r#""argOrigins":[{"index":0,"field":"a","origin":{"kind":"param","name":"id","index":0}},{"index":0,"field":"b","origin":{"kind":"param","name":"id","index":0},"transform":"int"}]"#,
                r#""argOrigins":[{"index":0,"origin":{"kind":"param","name":"id","index":0}}]"#,
            ]
        );
    }

    #[test]
    fn a_registrar_is_told_what_it_is_handed() {
        let source = "func Kick(api huma.API, make func() Car) {\n\tname := make().Name()\n\tadd(api, \"cars\", make, name, func() Car { return &garage.Car{} })\n\tadd(api, \"bays\", x)\n}";
        assert_eq!(
            told(source, &[("add", 3)]),
            [[
                r#""argSources":[{"index":2,"param":1},{"index":3,"param":1,"method":"Name"},{"index":4,"builds":"garage.Car"},"#,
                r#"{"index":0,"line":4},{"index":1,"line":4,"literal":"bays"},{"index":2,"line":4}],"#,
                r#""argOrigins":[{"index":2,"origin":{"kind":"param","name":"make","index":1}},{"index":1,"origin":{"kind":"literal","value":"cars"}}]"#,
            ]
            .concat()]
        );
    }
}
