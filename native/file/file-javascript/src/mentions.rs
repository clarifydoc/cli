//! Whether a text says a name.

use lookup::LookupMap;

/// `/[\w$]/`.
pub fn is_name_sign(c: char) -> bool {
    model::is_word(c) || c == '$'
}

/// The places where a text has a name that stands for itself: no letter, digit, `_` or `$` before it or behind it.
///
/// `/(?<![\w$])name(?![\w$])/g`.
pub fn places<'a>(text: &'a str, name: &'a str) -> impl Iterator<Item = usize> + 'a {
    let mut from = 0;
    std::iter::from_fn(move || {
        while let Some(found) = text.get(from..).and_then(|rest| rest.find(name)) {
            let start = from + found;
            // A name of other letters may stand over itself, and one without any stands at every place.
            from = start + text[start..].chars().next().map_or(1, char::len_utf8);
            if !text[..start].ends_with(is_name_sign) && !text[start + name.len()..].starts_with(is_name_sign) {
                return Some(start);
            }
        }
        None
    })
}

/// The places of each of these names, for more than a few of them: the text is read once.
///
// port: src/extractors/plugins/javascript/mentions.ts#placesOf@703826612a80
pub fn places_of<'a>(text: &'a str, names: impl IntoIterator<Item = &'a str>) -> LookupMap<&'a str, Vec<usize>> {
    let mut found: LookupMap<&str, Vec<usize>> = LookupMap::new();
    for name in names {
        let is_word = !name.is_empty() && name.chars().all(is_name_sign);
        found.entry(name).or_insert_with(|| if is_word { Vec::new() } else { places(text, name).collect() });
    }
    let mut from = 0;
    for word in text.split(|c| !is_name_sign(c)) {
        if !word.is_empty() && found.contains_key(word) {
            found.entry(word).and_modify(|at| at.push(from));
        }
        from += word.len() + text[from + word.len()..].chars().next().map_or(0, char::len_utf8);
    }
    found
}

/// Whether it has one.
pub fn mentions(text: &str, name: &str) -> bool {
    places(text, name).next().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_stands_for_itself() {
        assert_eq!(places("club clubs $club club.club(club)", "club").collect::<Vec<_>>(), [0, 17, 22, 27]);
        assert!(!mentions("clubclub", "club") && mentions("été", "t") && !mentions("a", ""));
        assert_eq!(places("a$a a$a", "a$a").count(), 2);
        assert_eq!(places("ééé", "éé").collect::<Vec<_>>(), [0, 2]);
        assert_eq!(places("a = b", "").collect::<Vec<_>>(), [2, 3]);
    }

    #[test]
    fn names_are_found_together_as_alone() {
        let text = "ééé = $a + a.été(a$a), é 😀 a = ";
        let names = ["a", "$a", "a$a", "éé", "été", "t", "", "kit", "é", "= $a"];
        let together = places_of(text, names);
        for name in names {
            assert_eq!(together.get(name), Some(&places(text, name).collect::<Vec<_>>()), "{name}");
        }
    }
}
