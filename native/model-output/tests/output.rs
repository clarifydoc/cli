//! The summary and the payload of a small run: they are read into a store that holds the facts of its files too.

use model::{read, write, Confidence, HasModel, Num, SubProject};
use model_output::{NormalizedProjectAnalysis, Output, PageRef, PayloadSymbolLinkViaUsage, ReportPayload};

#[test]
fn a_summary_refers_to_its_files_by_number_or_by_path() {
    let mut output = Output::default();
    let json = r#"{
      "projectRoot": "league", "schemaVersion": 11, "files": ["src/club.ts", "src/bench.ts"],
      "subProjects": [{ "id": "web", "name": "web", "root": "web", "kind": "node", "markers": ["package.json"] }],
      "elements": [{ "id": "0:transfer", "kind": "function", "line": 2 }, { "id": "1:add", "isExternal": false }],
      "symbolLinks": [{ "from": 0, "fromLine": 3, "to": 1, "callName": "bench.add", "confidence": "INFERRED", "viaUsage": [[1, 7], [0, 4, 1, 0]] }],
      "componentGraph": { "src/club.ts": [1, "src/stand.ts"], "10": [], "2": [0] }
    }"#;
    let summary: NormalizedProjectAnalysis = read(&mut output, json).unwrap();
    // A record of the crate `model` in one of this crate.
    let web: SubProject = summary.sub_projects.of(&output)[0];
    assert_eq!(output.model().strings.get(web.kind), "node");
    let link = summary.symbol_links.of(&output)[0];
    assert_eq!((link.from, link.to, link.confidence), (0, 1, Some(Confidence::Inferred)));
    let sites = link.via_usage.unwrap().of(&output);
    assert_eq!((sites[0].file, sites[0].line, sites[0].through.len()), (1, 7, 0));
    assert_eq!(sites[1].through.of(&output), [1, 0]);
    assert_eq!(summary.elements.of(&output)[0].line, Num::new(2));

    let pages = summary.component_graph.rows(&output);
    let keys: Vec<&str> = pages.iter().map(|page| output.model().strings.get(page.key)).collect();
    assert_eq!(keys, ["2", "10", "src/club.ts"], "the order JavaScript gives an object's keys");
    let [PageRef::Number(1), PageRef::Text(stand)] = pages[2].value.of(&output) else { panic!("a number and a path") };
    assert_eq!(output.model().strings.get(*stand), "src/stand.ts");

    let written = write(&output, &summary);
    let again: NormalizedProjectAnalysis = read(&mut output, &written).unwrap();
    assert_eq!(write(&output, &again), written);
}

#[test]
fn a_payload_link_has_its_sites_or_0_for_those_that_are_not_listed() {
    let mut output = Output::default();
    let link = |via: &str| format!(r#"{{"projectName":"league","symbolLinks":[["src/club.ts",0,3,1,0,1,1,2,{via}]]}}"#);
    let of = |output: &mut Output, via: &str| {
        let payload: ReportPayload = read(output, &link(via)).unwrap();
        payload.symbol_links.of(output)[0].via_usage
    };
    assert!(matches!(of(&mut output, "0"), Some(PayloadSymbolLinkViaUsage::Number(_))));
    assert!(matches!(of(&mut output, r#"[["src/club.ts",3]]"#), Some(PayloadSymbolLinkViaUsage::List(sites)) if sites.len() == 1));
    for other in ["1", "true"] {
        let error = read::<_, ReportPayload>(&mut output, &link(other)).unwrap_err().to_string();
        assert!(error.starts_with(&format!("PayloadSymbolLink.viaUsage: {other}, which its type does not list")), "{error}");
    }
}
