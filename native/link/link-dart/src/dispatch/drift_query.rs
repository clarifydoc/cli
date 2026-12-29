//! The queries of a `.drift` file. `match_report.drift` declares `playedMatches: SELECT …`, and Drift generates an accessor of the
//! database for it, `matchReportDrift`: `_db.matchReportDrift.playedMatches()` runs the query.

use js_regex::js_regex;
use link_api::{NumberMap, Res, Text};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use link_shared::file_name;
use model::{Confidence, FileAnalysis, Language};

/// The links of `drift-query`. A file name that two files share names none.
// port: src/extractors/plugins/dart/drift-queries.ts#DriftQueryResolver.resolve@0b606be3d80f
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut by_accessor: NumberMap<Text, Option<&FileAnalysis>> = NumberMap::default();
    for file in cx.files_of(Language::Sql) {
        if let Some(name) = file_name(run.path(file.file_path)).strip_suffix(".drift") {
            by_accessor.entry(run.texts.keep(&accessor_of(name))).and_modify(|known| *known = None).or_insert(Some(file));
        }
    }
    if by_accessor.is_empty() {
        return Ok(links);
    }
    for file in cx.files_of(Language::Dart) {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                let Some(found) = js_regex!(r"(?:^|\.)([a-z]\w*Drift)\.([A-Za-z_]\w*)$").exec(run.text(call.name), 0) else { continue };
                let accessor = found.get(1).and_then(|accessor| run.texts.find(accessor));
                let Some(queries) = accessor.and_then(|accessor| *by_accessor.get(&accessor)?) else { continue };
                let Some(query) = queries.functions.of(model).iter().find(|query| Some(run.text(query.name)) == found.get(2)) else { continue };
                let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                let target = Spot { file: queries.file_path, symbol: query.name.into(), line: query.line };
                links.push(DispatchLink::between(source, call.name.into(), target, Confidence::Extracted));
            }
        }
    }
    Ok(links)
}

/// What Drift calls the accessor of a file: `match_report` has `matchReportDrift`.
fn accessor_of(name: &str) -> String {
    js_regex!(r"[_-]+([a-z0-9])", "g").replace_with(name, |found| found.get(1).unwrap_or_default().to_ascii_uppercase()) + "Drift"
}

#[cfg(test)]
mod tests {
    use super::accessor_of;

    #[test]
    fn an_accessor_is_named_by_its_file() {
        for (name, accessor) in [
            ("match_report", "matchReportDrift"),
            ("club", "clubDrift"),
            ("kit--2-shirts", "kit2ShirtsDrift"),
            ("_own", "OwnDrift"),
            ("club_", "club_Drift"),
            ("club_Kit", "club_KitDrift"),
        ] {
            assert_eq!(accessor_of(name), accessor);
        }
    }
}
