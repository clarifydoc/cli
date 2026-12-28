use super::*;

/// How sure a link to `target` of `garage.x` is that a chain of types found for the call of `play` in `club.x`, where the
/// import leads to that file.
fn sure(name: &str, garage: &str, target: &str) -> (SymbolLinkStrategy, Option<Confidence>) {
    let club = holding(&[&function("play", [1, 9], &calls(name, 5, ""))], &[], "");
    with_run(Given { files: &[("club.x", &club), ("garage.x", garage)], ..Given::default() }, |cx| {
        let (site, file) = (cx.site("club.x", "play", 5), cx.file_of("garage.x"));
        let ControlFlow::Continue(asked) = cx.asked(site).unwrap() else { panic!("the form of the name says it") };
        let found = cx.call_link(site, (file, cx.name(target), 2), Confidence::Inferred, SymbolLinkStrategy::Injection);
        let link = cx.confirmed_by_the_path(site, &asked, Some(file), found).unwrap();
        assert_eq!(link.target_symbol, found.target_symbol, "the chain says what is meant");
        (link.strategy, link.confidence)
    })
}

const SURE: (SymbolLinkStrategy, Option<Confidence>) = (SymbolLinkStrategy::DeepQualified, Some(Confidence::Extracted));
const GUESS: (SymbolLinkStrategy, Option<Confidence>) = (SymbolLinkStrategy::Injection, Some(Confidence::Inferred));

#[test]
fn a_chain_that_the_written_path_confirms_is_sure() {
    let garage = holding(&[], &[&class("Garage", [1, 9], &[function("park", [2, 3], "")], "")], "");
    assert_eq!(sure("Garage.open().park", &garage, "Garage.park"), SURE);
    assert_eq!(sure("Garage.open.park", &garage, "Garage.park"), GUESS, "no chain of calls");
    assert_eq!(sure("Garage.open().park", &garage, "Garage.close"), GUESS, "the name alone states another member");
    assert_eq!(sure("Garage.open().wash", &garage, "Garage.wash"), GUESS, "the file does not have it");
}

#[test]
fn of_two_classes_with_the_member_the_written_path_names_one() {
    let park = || [function("park", [2, 3], "")];
    let garage = holding(&[], &[&class("Garage", [1, 9], &park(), ""), &class("Yard", [11, 19], &[function("park", [12, 13], "")], "")], "");
    assert_eq!(sure("Garage.open().park", &garage, "Garage.park"), SURE);
    assert_eq!(sure("Garage.open().park", &garage, "Yard.park"), GUESS);
    assert_eq!(sure("Garage().park", &garage, "Garage.park"), GUESS, "two parts are no path");
}
