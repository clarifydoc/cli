//! The input of the graph insights as it comes in: whole, in pieces, and wrong.

use linker::{GraphInput, GraphPart, Step};

fn numbers(numbers: &[i32]) -> Vec<u8> {
    numbers.iter().flat_map(|number| number.to_le_bytes()).collect()
}

/// Two files of a club that link to each other.
fn club(changed: Option<(GraphPart, &[i32])>) -> GraphInput {
    let mut input = GraphInput::default();
    input.take(GraphPart::Names, b"\"club.ts\"\n").unwrap();
    input.take(GraphPart::Names, "\"M\u{fc}ller.ts\"\n".as_bytes()).unwrap();
    input.take(GraphPart::Texts, b"\"imports\"\n\"kick\"\n").unwrap();
    let parts: [(GraphPart, &[i32]); 4] =
        [(GraphPart::Lines, &[3, -1]), (GraphPart::FileLinks, &[0, 1, 1, 3, 0]), (GraphPart::Imports, &[0, 1, 1]), (GraphPart::SymbolUses, &[0, 2, 1, 1, 0])];
    for (part, own) in parts {
        let bytes = numbers(changed.filter(|(other, _)| *other == part).map_or(own, |(_, numbers)| numbers));
        // A record may be cut between two pieces, a number never.
        let (first, rest) = bytes.split_at(bytes.len().min(8));
        input.take(part, first).unwrap();
        input.take(part, rest).unwrap();
    }
    input
}

fn lists(input: GraphInput) -> Result<Vec<String>, String> {
    let mut graph = input.whole()?;
    let mut pieces = Vec::new();
    for step in [Step::Communities, Step::Topology, Step::BlastRadius] {
        let mut output = graph.step(step)?;
        pieces.extend(std::iter::from_fn(|| output.next_piece()));
    }
    Ok(pieces)
}

#[test]
fn each_step_gives_its_lists() {
    assert_eq!(
        lists(club(None)).unwrap(),
        [
            r#"{"part":"groups","items":[]}"#,
            r#"{"part":"communities","items":[[[1,0],1]]}"#,
            r#"{"part":"godNodes","items":[[1,1],[0,1]]}"#,
            r#"{"part":"surprises","items":[]}"#,
            concat!(
                r#"{"part":"questions","items":[["ambiguous-edge","Is the link between `club.ts` and `Müller.ts` real, or did the resolver guess?","Edge tagged AMBIGUOUS (imports) — confidence is low."],"#,
                r#"["isolated-node","What connects `club.ts`, `Müller.ts` to the rest of the system?","2 weakly-connected file(s) — possible missing edges or undocumented components."]]}"#
            ),
            r#"{"part":"blastRadius","items":[[1,1,0,1,2,"medium",[0],[],[],[[1,1,0,2]],"safe",1,false,1,3,30],[0,0,0,0,1,"low",[],[],[1],[],"safe",0,false,1,3,30]]}"#,
        ]
    );
}

#[test]
fn what_cannot_be_read_is_an_error() {
    for (part, numbers, error) in [
        (GraphPart::FileLinks, &[0, 9, 1, 3, 0][..], "FileLinks holds 9, and there are 2"),
        (GraphPart::FileLinks, &[0, 1, 1, 4, 0], "FileLinks holds 4, and there are 4"),
        (GraphPart::Imports, &[0, 2, 1], "Imports ends within a record"),
        (GraphPart::Imports, &[-1], "Imports holds -1"),
        (GraphPart::SymbolUses, &[0, 2, 1, 5, 0], "SymbolUses holds 5, and there are 2"),
        (GraphPart::Lines, &[1, 2, 3], "3 files came for 2 names"),
    ] {
        assert_eq!(lists(club(Some((part, numbers)))).unwrap_err(), error);
    }
    assert!(GraphInput::default().take(GraphPart::Names, b"club.ts\n").unwrap_err().starts_with("Names cannot be read"));
    assert_eq!(club(None).whole().unwrap().step(Step::Topology).err().unwrap(), "the communities are not known yet");
    assert_eq!((GraphPart::of(7), Step::of(3)), (None, None));
}
