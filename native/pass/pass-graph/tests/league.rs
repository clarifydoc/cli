//! The passes on projects small enough to work out by hand.

use model::Confidence;
use pass_graph::*;

const CLUB: File = File(0);
const CAR: File = File(1);
const PIT: File = File(2);
const CUP: File = File(3);

fn names() -> Names<'static> {
    Names::new(vec!["club.ts", "car.ts", "pit.ts", "Cup.ts"])
}

fn link(source: File, target: File, proximity: u32, confidence: Confidence) -> FileLink<'static> {
    FileLink { source, target, proximity, confidence: Some(confidence), reason: "imports" }
}

/// Teams of three that all know each other, each known to the next one by one far link.
fn teams(count: u32) -> (Vec<String>, Vec<File>, Vec<FileLink<'static>>) {
    let files: Vec<File> = (0..count * 3).map(File).collect();
    let mut links = Vec::new();
    for team in 0..count {
        let [a, b, c] = [0, 1, 2].map(|player| File(team * 3 + player));
        links.extend([(a, b), (b, c), (c, a)].map(|(from, to)| link(from, to, 1, Confidence::Extracted)));
        if team + 1 < count {
            links.push(link(c, File(team * 3 + 3), 3, Confidence::Inferred));
        }
    }
    (files.iter().map(|file| format!("player{:02}.ts", file.0)).collect(), files, links)
}

#[test]
fn names_are_sorted_by_their_utf_16_units() {
    let names = Names::new(vec!["\u{FF5E}.ts", "\u{1F3C6}.ts", "b.ts", "B.ts"]);
    assert_eq!(names.sorted(&[File(0), File(1), File(2), File(3)]), [File(3), File(2), File(1), File(0)]);
    assert_eq!(names.ranked(names.rank(File(1))), File(1));
}

#[test]
fn each_team_is_a_community() {
    let (paths, files, links) = teams(4);
    let names = Names::new(paths.iter().map(String::as_str).collect());
    let found = communities(&names, &files, &links);
    assert_eq!(found.files, files.chunks(3).map(<[File]>::to_vec).collect::<Vec<_>>());
    assert_eq!(found.cohesion, [1.0; 4]);
    // The first two teams and the last two are nearer to each other than those in the middle.
    assert_eq!(community_groups(&names, &links, &found), [0, 0, 1, 1]);
}

#[test]
fn no_file_too_many_files_and_a_file_alone() {
    assert_eq!(communities(&Names::new(Vec::new()), &[], &[]), Communities::default());
    let many: Vec<File> = (0..5001).map(File).collect();
    assert_eq!(communities(&Names::new(vec![""; 5001]), &many, &[]), Communities::default());
    let alone = communities(&names(), &[CAR], &[link(CAR, CAR, 1, Confidence::Extracted), link(CAR, PIT, 1, Confidence::Extracted)]);
    assert_eq!(alone, Communities { files: vec![vec![CAR]], cohesion: vec![1.0] });
    assert_eq!(community_groups(&names(), &[], &alone), []);
}

#[test]
fn god_nodes_of_one_degree_come_by_path() {
    let imports = [(CLUB, vec![CAR, PIT]), (PIT, vec![CAR])];
    assert_eq!(god_nodes(&names(), &[PIT, CLUB, CAR, CUP], &imports, 10), [(CAR, 2), (CLUB, 2), (PIT, 2)]);
    assert_eq!(god_nodes(&names(), &[PIT, CLUB, CAR, CUP], &imports, 1), [(CAR, 2)]);
}

#[test]
fn a_link_is_a_surprise_by_what_speaks_against_it() {
    let known = Communities { files: vec![vec![CLUB, CAR], vec![PIT]], cohesion: vec![1.0, 1.0] };
    let links = [
        link(CLUB, CAR, 1, Confidence::Ambiguous),
        link(CAR, PIT, 1, Confidence::Inferred),
        link(CLUB, PIT, 1, Confidence::Ambiguous),
        link(PIT, PIT, 1, Confidence::Ambiguous),
    ];
    let found = surprising_connections(&names(), &links, &known, &[], 5);
    let reasons: Vec<_> = found.iter().map(|surprise| (surprise.link, surprise.score, surprise.reason.as_str())).collect();
    assert_eq!(
        reasons,
        [
            (2, 5, "ambiguous connection — not explicit in source; bridges separate communities"),
            (1, 4, "inferred connection — not explicit in source; bridges separate communities"),
        ]
    );
}

#[test]
fn questions_of_every_kind() {
    let known = Communities { files: vec![vec![CLUB, CAR], vec![PIT], vec![CUP; 5]], cohesion: vec![1.0, 1.0, 0.1] };
    // `car.ts` stands between one of the three pairs of the others: the club and the pit.
    let imports = [(CLUB, vec![CAR]), (CAR, vec![PIT])];
    let links = [link(CUP, CUP, 1, Confidence::Ambiguous)];
    let asked = suggest_questions(&names(), &[CLUB, CAR, PIT, CUP], &links, &known, &imports, 7);
    let texts: Vec<_> = asked.iter().map(|question| (question.kind, question.question.as_str(), question.why.as_str())).collect();
    assert_eq!(
        texts,
        [
            (
                QuestionKind::AmbiguousEdge,
                "Is the link between `Cup.ts` and `Cup.ts` real, or did the resolver guess?",
                "Edge tagged AMBIGUOUS (imports) — confidence is low."
            ),
            (
                QuestionKind::BridgeNode,
                "Why does `car.ts` connect 1 otherwise-separate communities?",
                "High centrality (0.333) — this file is a cross-community bridge."
            ),
            (
                QuestionKind::IsolatedNode,
                "What connects `club.ts`, `pit.ts`, `Cup.ts` to the rest of the system?",
                "3 weakly-connected file(s) — possible missing edges or undocumented components."
            ),
            (
                QuestionKind::LowCohesion,
                "Should community 2 (5 files) be split into smaller, more focused modules?",
                "Cohesion score 0.1 — nodes in this community are weakly interconnected."
            ),
        ]
    );
    assert_eq!(suggest_questions(&names(), &[CLUB, CAR, PIT, CUP], &links, &known, &imports, 2).len(), 2);
}

#[test]
fn a_change_reaches_those_who_import_and_those_who_import_them() {
    let used = |source, line| SymbolUse { source, line, target: PIT, symbol: 7, navigational: false };
    let uses = [used(CAR, 4), used(CAR, 2), used(CAR, 4), used(PIT, 1), SymbolUse { navigational: true, ..used(CLUB, 1) }];
    let files = [(CLUB, Some(10)), (CAR, Some(20)), (PIT, None)];
    let mut names_of_symbols = [""; 8];
    names_of_symbols[7] = "stop";
    let graph = with_reference_edges(
        &names(),
        &[(CLUB, vec![CAR]), (CAR, vec![PIT])],
        &[
            (CUP, vec![Reference { to: PIT, resolved: false, prerequisite: false }, Reference { to: CLUB, resolved: true, prerequisite: false }]),
            (CAR, vec![Reference { to: CLUB, resolved: true, prerequisite: true }]),
        ],
    )
    .into_owned();
    assert_eq!(graph, [(CLUB, vec![CAR]), (CAR, vec![PIT]), (CUP, vec![CLUB])]);

    let rows = blast_radius(&names(), &graph, &files, &uses, &names_of_symbols);
    let pit = Affected {
        file: PIT,
        direct: 1,
        transitive: 2,
        // 1 + 1/2 + 1/3
        impact: 1.8,
        centrality: 3,
        level: Level::Medium,
        affected: vec![CAR],
        further: vec![CUP, CLUB],
        depends_on: vec![],
        symbols: vec![SymbolUsage { symbol: 7, used_by: 2, callers: vec![(CAR, 2), (CAR, 4)] }],
        risk: Risk::Safe,
        depth: 3,
        infra: false,
        burden: Burden { files: 2, lines: Some(30) },
    };
    assert_eq!(
        rows.iter().map(|row| (row.file, row.impact, row.infra)).collect::<Vec<_>>(),
        [(PIT, 1.8, false), (CAR, 1.5, false), (CLUB, 1.0, false), (CUP, 0.0, true)]
    );
    assert_eq!(rows[0], pit);
    assert_eq!(pit.burden.tokens(), Some(300));
}
