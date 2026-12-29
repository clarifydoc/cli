//! The edges of the links, on the session that linking a small project leaves.

mod common;

use common::numbers;
use linker::{EdgesInput, EdgesPart, Input, Left, Part, Pass};

const SHARED: &str = r#"{"shared":{"sourceExtension":{"source":"\\.ts$","flags":""}},"manifests":{"typescript":{"has":{"standardImport":true,"importedFile":true}},"rust":{"has":{}}},"loaded":{"typescript":{"hasLoaded":{}},"rust":{"hasLoaded":{}}}}"#;

/// `Keeper` extends what another file declares and nothing imports; `play` calls a function and one of a generated module.
const FILES: [&str; 4] = [
    r#"{"filePath":"kit.ts","language":"typescript","functions":[{"name":"wash","line":1,"endLine":3,"isExported":true,"calls":[]}]}"#,
    r#"{"filePath":"play.ts","language":"typescript","imports":[{"source":"./kit","specifiers":["wash"],"line":1},{"source":"./pkg/squad","specifiers":["renew"],"line":2}],"functions":[{"name":"play","line":3,"endLine":9,"calls":[{"name":"wash","kind":"cross-file","target":"./kit","line":4},{"name":"renew","kind":"internal","line":5}]}],"classes":[{"name":"Keeper","extends":"Player","line":10}]}"#,
    r#"{"filePath":"player.ts","language":"typescript","classes":[{"name":"Player","line":1}]}"#,
    r#"{"filePath":"squad/lib.rs","language":"rust","functions":[{"name":"renew","line":2,"endLine":2,"isExported":true,"decorators":["bind"],"calls":[]},{"name":"hidden","line":4,"endLine":4,"isExported":true,"calls":[]}]}"#,
];

const RULE: &str = r#"{"tool":"bind","source":"squad","sourceExtension":".rs","output":"pkg/squad","outputExtension":".js","single":true,"rename":"same","decorator":{"name":"bind","required":true}}"#;

/// The numbers of the files.
const KIT: u32 = 0;
const PLAY: u32 = 1;
const PLAYER: u32 = 2;
const SQUAD: u32 = 3;

fn session() -> Left {
    let mut input = Input::default();
    input.take(Part::Paths, b"\"kit.ts\"\n\"play.ts\"\n\"player.ts\"\n\"squad/lib.rs\"\n").unwrap();
    input.take(Part::Analyses, FILES.join("\n").as_bytes()).unwrap();
    input.take(Part::PluginFacts, SHARED.as_bytes()).unwrap();
    input.take(Part::Rest, br#"{"analyses":[],"testDirectories":[],"packageKeys":[]}"#).unwrap();
    let mut left = Left::default();
    input.run(&mut left).unwrap();
    left
}

/// The lists that the pass gives, a piece a line.
fn run(session: &mut Left, parts: &[(EdgesPart, Vec<u8>)]) -> Result<Vec<String>, String> {
    let mut input = EdgesInput::default();
    for (part, piece) in parts {
        input.take(*part, piece)?;
    }
    let mut output = input.run(session)?;
    Ok(std::iter::from_fn(|| output.next_piece()).collect())
}

fn items<'a>(pieces: &'a [String], part: &str) -> &'a str {
    let start = format!(r#"{{"part":"{part}","items":["#);
    pieces.iter().find_map(|piece| piece.strip_prefix(&start)?.strip_suffix("]}")).unwrap_or_default()
}

#[test]
fn the_graphs_get_what_the_links_the_supertypes_and_the_embedded_files_say() {
    let parts = [
        (EdgesPart::ComponentGraph, numbers(&[1, 1, 4, 4, 0])),
        (EdgesPart::LinkGraph, numbers(&[1, 4])),
        (EdgesPart::Embedded, numbers(&[3, 4])),
        (EdgesPart::Paths, b"\"banner.txt\"\n".into()),
        (EdgesPart::Rules, RULE.into()),
    ];
    let mut session = session();
    let pieces = run(&mut session, &parts).unwrap();
    assert_eq!(items(&pieces, "edges"), format!("[{PLAY},[{KIT},{SQUAD},{PLAYER}]],[{SQUAD},[4]]"));
    assert_eq!(items(&pieces, "linkPairs"), format!("[{PLAY},{KIT}],[{PLAY},{SQUAD}],[{PLAY},{PLAYER}],[{SQUAD},4]"));
    let bridge = items(&pieces, "bridge");
    assert_eq!(bridge.matches(r#""targetSymbol":"renew""#).count(), 1, "{bridge}");
    assert!(!bridge.contains("hidden"));
    // A session is there for more than one run, and a run leaves it as it was.
    assert_eq!(run(&mut session, &parts).unwrap(), pieces);
}

#[test]
fn a_project_without_any_of_it_gets_the_edges_of_its_links() {
    let pieces = run(&mut session(), &[]).unwrap();
    assert_eq!(items(&pieces, "edges"), format!("[{PLAY},[{KIT},{PLAYER}]]"));
    for part in ["gone", "bridge", "launches"] {
        assert_eq!(items(&pieces, part), "", "{part}");
    }
}

#[test]
fn what_it_cannot_read_is_an_error_with_its_part() {
    let mut session = session();
    for (part, piece, why) in [
        (EdgesPart::LinkGraph, numbers(&[1]), "LinkGraph ends within a record"),
        (EdgesPart::LinkGraph, numbers(&[1, 2, 3]), "LinkGraph ends within a record"),
        (EdgesPart::LinkGraph, numbers(&[1, 9]), "LinkGraph holds 9, and there are 4"),
        (EdgesPart::ComponentGraph, numbers(&[1, 2, 3]), "ComponentGraph ends within a record"),
        (EdgesPart::Embedded, numbers(&[-1, 2]), "Embedded holds -1"),
        (EdgesPart::Paths, "banner.txt".into(), "Paths cannot be read: "),
        (EdgesPart::Rules, "[]".into(), "Rules cannot be read: "),
        (EdgesPart::Rules, b"\xff".into(), "Rules is no text: "),
    ] {
        let error = run(&mut session, &[(part, piece)]).unwrap_err();
        assert!(error.starts_with(why), "{error}");
    }
    assert_eq!(run(&mut Left::default(), &[]).unwrap_err(), "nothing is linked yet");
}
