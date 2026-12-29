//! The stored procedures and functions that a call names: `new SqlCommand("dbo.usp_SignPlayer")` of a program and `EXEC
//! usp_SignPlayer` of a script run what `CREATE PROCEDURE [dbo].[usp_SignPlayer]` declares. The link goes on to the tables that the routine
//! reads and writes.

use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use link_shared::written::after_last;
use model::{said, ClassInfo, Confidence, FileAnalysis, FunctionInfo, Language, Str, SymbolLinkRelation};

#[derive(Clone, Copy)]
struct Routine {
    place: Spot,
    project: Str,
    /// Its own name, without that of its package.
    name: Str,
    /// Whether it is one of a package body, which is reached as `package.routine` alone.
    is_member: bool,
}

type ByName = NumberMap<Text, Vec<Routine>>;

/// The routines of the scripts, by their names in small letters.
#[derive(Default)]
struct Routines {
    /// As they are declared, those of a package with its name.
    by_name: ByName,
    /// By the last part of the name, without those of packages.
    by_bare: ByName,
    has_packages: bool,
}

/// The links of `sql-routine`. A name as it is declared, schema and all, is sure; one that has a schema where the script gives none, or
/// none where it gives one, is taken for the only routine of that bare name. Of several nothing is taken.
// port: src/extractors/plugins/sql/routine-dispatch.ts#StoredRoutineResolver.resolve@fa737e8fb829
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let Routines { by_name, by_bare, has_packages } = routines_of(cx);
    let mut links = Vec::new();
    if by_name.is_empty() {
        return Ok(links);
    }
    let mut seen = NumberSet::default();
    let mut link = |source: Spot, call_name: Str, target: Spot, confidence: Confidence| {
        let ends = ((source.file, source.symbol), (target.file, target.symbol));
        if ends.0 != ends.1 && seen.insert(ends) {
            links.push(DispatchLink {
                by_text: true,
                relation: Some(SymbolLinkRelation::Dispatch),
                ..DispatchLink::between(source, call_name.into(), target, confidence)
            });
        }
    };
    let of = |routines: &ByName, name: &str, project: Str| pick(routines.get(&run.texts.find(name)?)?, project);
    for file in cx.files() {
        for source in file.data_sources.of(model).iter().filter(|source| source.routine(model).is_some()) {
            let Some(target) = said(source.target) else { continue };
            let written = js_regex!(r"\s*\(.*$").replace(&*unquoted(run.text(target)), "").to_lowercase();
            let exact = of(&by_name, &written, file.project_id).or_else(|| of(&by_name, last_two(&written), file.project_id));
            let Some(routine) = exact.or_else(|| of(&by_bare, after_last(&written, "."), file.project_id)) else { continue };
            let Some(symbol) = function_at(run, file, source.line) else { continue };
            let confidence = if exact.is_some() { Confidence::Extracted } else { Confidence::Inferred };
            link(Spot { file: file.file_path, symbol, line: source.line }, target, routine.place, confidence);
        }
    }
    // A call of a routine names one of a package in any case.
    if has_packages {
        for file in cx.files_of(Language::Sql) {
            for (class, function) in functions_of(run, file).filter(|(class, function)| class.is_some() || !is_setup(run, function)) {
                for call in function.calls.of(model).iter().filter(|call| run.text(call.name).contains('.')) {
                    let written = unquoted(run.text(call.name)).to_lowercase();
                    if let Some(routine) = of(&by_name, last_two(&written), file.project_id).filter(|routine| routine.is_member) {
                        let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                        link(source, call.name, routine.place, Confidence::Extracted);
                    }
                }
            }
        }
    }
    Ok(links)
}

fn routines_of(cx: &DispatchCx) -> Routines {
    let run = cx.run;
    let model = run.model();
    let mut routines = Routines::default();
    for file in cx.files_of(Language::Sql) {
        for (class, function) in functions_of(run, file) {
            let is_package =
                |class: &ClassInfo| class.markers.is_some_and(|markers| markers.of(model).iter().any(|marker| run.text(*marker) == "package-body"));
            if class.map_or(is_setup(run, function), |class| !is_package(class)) {
                continue;
            }
            let place = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: function.line };
            let routine = Routine { place, project: file.project_id, name: function.name, is_member: class.is_some() };
            let name = run.texts.get(place.symbol).to_lowercase();
            routines.by_name.entry(run.texts.keep(&name)).or_default().push(routine);
            if class.is_none() {
                routines.by_bare.entry(run.texts.keep(after_last(&name, "."))).or_default().push(routine);
            }
            routines.has_packages |= class.is_some();
        }
    }
    routines
}

/// The statements of a script or a program outside of its functions.
fn is_setup(run: &Run, function: &FunctionInfo) -> bool {
    run.text(function.name) == "<setup>"
}

/// A name without the marks around its parts: `[dbo].[Clubs]` is `dbo.Clubs`.
fn unquoted(name: &str) -> String {
    name.replace(['[', ']', '"', '`'], "")
}

/// `app.fee_pkg.bill_club` is `fee_pkg.bill_club`.
// port: src/extractors/plugins/sql/routine-dispatch.ts#lastTwo@5a51f695c0ff
fn last_two(name: &str) -> &str {
    name.rmatch_indices('.').nth(1).map_or(name, |(at, _)| &name[at + 1..])
}

/// The one routine of the candidates, those of the caller's project before the others. One that a file declares twice is one.
// port: src/extractors/plugins/sql/routine-dispatch.ts#pick@7fee4d119c19
fn pick(all: &[Routine], project: Str) -> Option<Routine> {
    let has_own = all.iter().any(|routine| routine.project == project);
    let mut pool = all.iter().filter(|routine| !has_own || routine.project == project);
    let first = pool.next()?;
    pool.all(|routine| (routine.place.file, routine.name) == (first.place.file, first.name)).then_some(*first)
}

/// The innermost function whose lines hold this one, else the statements of the file where it has any.
// port: src/extractors/plugins/sql/routine-dispatch.ts#enclosing@b1ec443ba163
fn function_at<'m>(run: &Run<'m>, file: &'m FileAnalysis, line: u32) -> Option<Text> {
    let (own, rest): (Vec<_>, Vec<_>) = functions_of(run, file).partition(|(class, function)| class.is_some() || !is_setup(run, function));
    let around = own.into_iter().filter(|(_, function)| function.line <= line && line <= function.end_line);
    let innermost = around.min_by_key(|(_, function)| function.end_line - function.line);
    innermost.or(rest.first().copied()).map(|(class, function)| symbol_of(run, class, function))
}

#[cfg(test)]
mod tests {
    use super::last_two;

    #[test]
    fn a_name_ends_with_its_package_and_routine() {
        for (name, ends) in
            [("app.fee_pkg.bill", "fee_pkg.bill"), ("a.b.c.d", "c.d"), ("fee_pkg.bill", "fee_pkg.bill"), ("bill", "bill"), ("", ""), ("a..b", ".b")]
        {
            assert_eq!(last_two(name), ends);
        }
    }
}
