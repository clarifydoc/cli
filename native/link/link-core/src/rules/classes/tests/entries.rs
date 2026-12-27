use super::plain;
use crate::tests::{borrowed, classes, importing, with_shared, Given, PATH_HOOKS};
use crate::ClassEntry;
use link_api::Text;

const HEADERS: &str = r#""importsShareScope":true,"declarationExtensions":[".h"],"#;

/// Whether `a.cpp` can mean by `Club` the one class of the project that has the name.
fn means(stated: &str, parts_apart: bool, own: &str, files: [(&str, String); 2]) -> bool {
    let shared = r#""languageOfExtension":{".h":"cpp",".cpp":"cpp"},"familyOfExtension":{"h":"c","cpp":"c"}"#;
    let rows = borrowed(&files);
    let stated = format!(r#"{stated}"has":{{"importedFile":true}}"#);
    let given = Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files: &[("a.cpp", own), rows[0], rows[1]], ..Given::default() };
    with_shared(
        shared,
        given,
        |_, _| (),
        |cx| {
            let file = cx.file_of("cup/club.h");
            let entry = ClassEntry { file, project: Text::EMPTY, line: 1, constructor: None, count: 1, parts_apart };
            cx.means_only_class(cx.file_of("a.cpp"), entry, cx.name("Club")).unwrap()
        },
    )
}

#[test]
fn a_class_with_parts_in_other_folders_is_meant_through_an_include() {
    let club = classes(&[plain("Club")]);
    let of = |stated: &str, own: &[&str], between: &[&str]| means(stated, true, &importing(own), [("cup/club.h", club.clone()), ("b.h", importing(between))]);
    assert!(!of(HEADERS, &[], &[]));
    assert!(of("", &[], &[]), "the language declares in no headers");
    assert!(of(HEADERS, &["cup/club.h"], &[]) && of(HEADERS, &["b.h"], &["cup/club.h"]));
    assert!(of(HEADERS, &["club.h"], &[]) && of(HEADERS, &["b.h"], &["club.h"]), "an include that led nowhere writes the end of the path");
    assert!(!of(HEADERS, &["lub.h"], &[]) && !of(HEADERS, &[], &["club.h"]));
    assert!(means(HEADERS, false, "", [("cup/club.h", club.clone()), ("b.h", String::new())]), "no part is elsewhere");
}

#[test]
fn a_private_class_is_meant_in_its_own_file_only() {
    let club = classes(&[crate::tests::class("Club", [1, 9], &[], r#""markers":["private"]"#)]);
    assert!(!means("", false, "", [("cup/club.h", club), ("b.h", String::new())]));
}
