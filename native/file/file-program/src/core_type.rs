//! The type that a mapper means where a list, a promise or what can be missing is written around it.

use js_regex::js_regex;
use model::trim;

/// How many types can stand around one.
const DEEPEST: usize = 10;

/// The innermost name of a type: `Player` of `Vec<Option<league::Player>>`, `Mapped[list["Player"]]` and `Player[] | null`.
/// Of a list of types it is the last one.
///
// port: src/extractors/entities/base.ts#EntityExtractor.coreType@68dc5e28b2e7
pub fn core_type(written: &str) -> Option<String> {
    let mut of = trim(written).to_string();
    for _ in 0..DEEPEST {
        let bare = without_a_wrapper(&of);
        if bare == of {
            break;
        }
        of = bare;
    }
    let last = trim(of.rsplit(',').next().unwrap_or_default());
    let last = last.strip_prefix(['"', '\'', '`']).unwrap_or(last);
    let last = last.strip_suffix(['"', '\'', '`']).unwrap_or(last);
    let name = last.rsplit(['.', ':']).next().unwrap_or_default();
    js_regex!(r"[A-Za-z_$][\w$]*").exec(name, 0).and_then(|found| found.get(0).map(str::to_string))
}

fn without_a_wrapper(of: &str) -> String {
    let angle = js_regex!(r"^(?:Promise|Collection|List|Set|Array|ReadonlyArray|Observable|Option|Ref|Rel|Iterable|Seq|Vec|Box|Arc|Rc)\s*<\s*([^]*)>\s*$");
    let square =
        js_regex!(r"^(?:Mapped|WriteOnlyMapped|DynamicMapped|list|List|set|Set|frozenset|tuple|Sequence|Optional|Iterable|Collection)\s*\[\s*([^]*?)\s*\]$");
    let of = js_regex!(r"\?\s*$").replace(of, "");
    let of = js_regex!(r"\s*\|\s*(null|undefined)\b", "gi").replace(trim(&of), "");
    let of = trim(&of);
    let of = angle.first_group(of).map_or(of, trim);
    let of = square.first_group(of).map_or(of, trim);
    trim(&js_regex!(r"\[\]\s*$").replace(of, "")).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_stands_inside_of_others() {
        let written = ["Vec<Option< league::Player >>", "Mapped[list[\"Player\"]]", "Player[] | null", "Promise<Player?>", "'Player'", " Player ? "];
        assert_eq!(written.map(core_type), [(); 6].map(|()| Some("Player".to_string())));
        assert_eq!(["Dict[str, Club]", "HashMap<String, Club>", "a.b.Club<T>", "&'a str"].map(|of| core_type(of).unwrap()), ["Club", "Club", "Club", "a"]);
        assert_eq!(["", " ", "9", "Vec<>", "Club,"].map(core_type), [const { None }; 5]);
    }
}
