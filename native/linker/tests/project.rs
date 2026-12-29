//! A small project through the whole module: the input in pieces, the run, the output in pieces.

use linker::{Input, Left, Part, Pass};

const SHARED: &str = r#"{"shared":{"sourceExtension":{"source":"\\.ts$","flags":""}},"manifests":{"typescript":{"has":{"standardImport":true,"importedFile":true}}},"loaded":{"typescript":{"hasLoaded":{}}}}"#;

const REST: &str = r#"{"analyses":[],"testDirectories":[],"packageKeys":[]}"#;

/// `play` calls `wash` twice and `rest` once, both of another file.
const CLUB: &str = r#"{"filePath":"src/club.ts","language":"typescript","imports":[{"source":"./kit","specifiers":["wash","rest"],"line":1}],
    "functions":[{"name":"play","line":1,"endLine":9,"calls":[
    {"name":"wash","kind":"cross-file","target":"./kit","line":2},{"name":"wash","kind":"cross-file","target":"./kit","line":4},
    {"name":"rest","kind":"cross-file","target":"./kit","line":5}]}]}"#;

const KIT: &str = r#"{"filePath":"src/kit.ts","language":"typescript","functions":[
    {"name":"wash","line":1,"endLine":3,"isExported":true,"calls":[]},{"name":"rest","line":5,"endLine":7,"isExported":true,"calls":[]}]}"#;

fn pending(name: &str, line: u32, more: &str) -> String {
    format!(
        r#"{{"sourceFile":"src/club.ts","sourceSymbol":"play","sourceLine":{line},"callName":"{name}","targetFile":"src/kit.ts","targetSymbol":"{name}","targetLine":1,"strategy":"direct","relation":"calls"{more}}}"#
    )
}

/// The project with this rest of the input and these pending links.
fn project(rest: &str, pending: &[String]) -> Result<Input, String> {
    let mut input = Input::default();
    let line = |json: &str| json.replace('\n', "") + "\n";
    // Two lines in one piece, and two pieces of one part.
    input.take(Part::Paths, b"\"src/club.ts\"\n\"src/kit.ts\"\n")?;
    input.take(Part::Analyses, line(CLUB).as_bytes())?;
    input.take(Part::Analyses, line(KIT).as_bytes())?;
    input.take(Part::PluginFacts, SHARED.as_bytes())?;
    input.take(Part::Rest, rest.as_bytes())?;
    input.take(Part::PendingLinks, pending.join("\n").as_bytes())?;
    Ok(input)
}

/// What stands in the output, a piece a line.
fn output(rest: &str, pending: &[String]) -> Result<Vec<String>, String> {
    let mut output = project(rest, pending)?.run(&mut Left::default())?;
    Ok(std::iter::from_fn(|| output.next_piece()).collect())
}

fn items<'a>(pieces: &'a [String], part: &str) -> Vec<&'a str> {
    let start = format!(r#"{{"part":"{part}","items":["#);
    pieces.iter().filter_map(|piece| piece.strip_prefix(&start)?.strip_suffix("]}")).collect()
}

const WASH: &str =
    r#"{"sourceFile":"src/club.ts","sourceSymbol":"play","sourceLine":2,"callName":"wash","targetFile":"src/kit.ts","targetSymbol":"wash","targetLine":1,"#;

#[test]
fn the_links_of_a_project_and_the_lists_that_are_empty() {
    let pieces = output(REST, &[]).unwrap();
    let links = items(&pieces, "links");
    assert_eq!(links.len(), 1, "one piece");
    assert!(links[0].starts_with(&format!(r#"{WASH}"strategy":"direct","relation":"calls"}},"#)), "{}", links[0]);
    assert_eq!(links[0].matches(r#""sourceFile""#).count(), 4, "two calls and the two names of the import");
    for (part, held) in [("patches", vec![""]), ("droppedRoutes", vec![""]), ("pending", vec![""]), ("needs", vec![""]), ("dispatchLinks", vec!["0"])] {
        assert_eq!(items(&pieces, part), held, "{part}");
    }
    for part in ["attributeWrites", "libraryTypes"] {
        assert_eq!(items(&pieces, part), [""; 0], "nobody wants {part}");
    }
}

#[test]
fn what_is_wanted_comes_though_it_is_empty() {
    let rest = REST.replace(r#""packageKeys""#, r#""wants":{"attributeWrites":true,"libraryTypes":true},"packageKeys""#);
    let pieces = output(&rest, &[]).unwrap();
    assert_eq!((items(&pieces, "attributeWrites"), items(&pieces, "libraryTypes")), (vec![""], vec![""]));
}

#[test]
fn a_pending_link_stands_in_the_list_by_its_number_and_says_what_was_folded_into_it() {
    let sure = r#","confidence":"EXTRACTED""#;
    let given = [pending("dry", 7, sure), pending("dry", 8, sure), pending("wash", 1, sure), pending("wash", 9, sure)];
    let pieces = output(REST, &given).unwrap();
    let links = items(&pieces, "links")[0];
    assert!(links.ends_with("},0"), "neither repeat stands there: {links}");
    assert!(links.starts_with("2,{"), "an earlier line takes the place of the linker's own: {links}");
    let folded = items(&pieces, "pending")[0];
    assert_eq!(folded, r#"[0,[{"line":8,"confidence":"EXTRACTED"}]],[2,[{"line":2},{"line":9,"confidence":"EXTRACTED"}]]"#);
}

#[test]
fn the_links_are_the_same_in_every_order_of_the_loop() {
    let rest = |order: &str| REST.replace(r#""packageKeys""#, &format!(r#""loopOrder":{order},"packageKeys""#));
    assert_eq!(output(&rest("[1,0]"), &[]).unwrap(), output(REST, &[]).unwrap());
    assert_eq!(output(&rest("[1,2]"), &[]).unwrap_err(), "`loopOrder` names the file 2 of 2");
}

#[test]
fn what_cannot_be_read_or_said_is_an_error() {
    let why = |given: String| output(REST, &[given]).unwrap_err();
    assert_eq!(why(pending("dry", 7, r#","navigational":false"#)), "the pending link of dry has `navigational: false`");
    assert_eq!(why(pending("dry", 7, r#","resolvedBy":"lsp""#)), "the pending link of dry has a `resolvedBy` that is not of the text");
    assert_eq!(why(pending("dry", 7, "").replace("src/kit.ts", "src/car.ts")), "a pending link names src/car.ts, which has no analysis");
    assert_eq!(why(pending("dry", 7, "").replace(r#","relation":"calls""#, "")), "the pending link of dry has no relation");
    assert!(why(pending("dry", 7, r#","boots":1"#)).starts_with("PendingLinks cannot be read: "));

    let mut input = project(REST, &[]).unwrap();
    let why = input.take(Part::Analyses, br#"{"filePath":"src/club.ts","language":"typescript","boots":1}"#).unwrap_err();
    assert!(why.starts_with("the analysis number 2 cannot be read: "), "{why}");
    let mut input = project(REST, &[]).unwrap();
    input.take(Part::Paths, b"\"src/car.ts\"").unwrap();
    assert_eq!(input.run(&mut Left::default()).err().unwrap(), "2 analyses came for 3 paths");
    assert_eq!(Input::default().run(&mut Left::default()).err().unwrap(), "the input has no rest");
}

#[test]
fn a_long_list_comes_in_pieces() {
    // Nine thousand names, each told six times: the first link of a name stands for all, and the lines and columns of the others
    // make the list long.
    let sure = |column: u32| format!(r#","sourceColumn":{column},"confidence":"EXTRACTED""#);
    let given: Vec<_> = (0..54_000).map(|at| pending(&format!("dry{}", at % 9000), at % 18_000 + 1, &sure(at))).collect();
    let pieces = output(REST, &given).unwrap();
    let folded = items(&pieces, "pending");
    assert!(folded.len() > 1, "{}", folded.len());
    assert!(folded.iter().all(|piece| piece.starts_with('[') && piece.len() < (1 << 20) + 1000));
    assert_eq!(folded.iter().map(|piece| piece.matches("[{").count()).sum::<usize>(), 9000);
}
