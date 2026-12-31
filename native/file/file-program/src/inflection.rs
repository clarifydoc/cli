//! How the conventions of a mapper write a name.

use js_regex::js_regex;

/// The name of a type as a column holds it: `MatchReport` is `match_report`.
///
// port: src/extractors/plugins/shared/inflection.ts#underscore@33fec7da8d61
pub fn underscore(name: &str) -> String {
    let parted = js_regex!(r"([a-z0-9])([A-Z])", "g").replace(name, "$1_$2");
    js_regex!(r"([A-Z]+)([A-Z][a-z])", "g").replace(&*parted, "$1_$2").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_words_of_a_name_are_parted() {
        let of = ["MatchReport", "FIFAClub", "Club9Kit", "away_kit", "Éclair", "league::Club-A"].map(underscore);
        assert_eq!(of, ["match_report", "fifa_club", "club9_kit", "away_kit", "éclair", "league::club-a"]);
    }
}
