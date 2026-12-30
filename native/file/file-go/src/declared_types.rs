//! Names that a file gives to types: other names of a type, and collections with a name.

use file_core::Record;
use js_regex::js_regex;
use model::{trim, trim_end, Writer};

use crate::text::Text;

/// A name and the type that it stands for, as it is written.
#[derive(Debug, PartialEq)]
pub struct Named<'t> {
    pub name: &'t str,
    pub of: &'t str,
    /// From 1.
    pub line: u32,
}

impl Record for Named<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("type").text(self.of);
        out.key("line").whole(self.line.into());
    }
}

/// `type Repo = store.ClubRepo`, alone or in a group. Without the `=` it is a type of its own.
///
// port: src/extractors/plugins/go/type-aliases.ts#extractGoTypeAliases@d5fc80874965
// port: src/extractors/plugins/go/type-aliases.ts#SINGLE@030cf1a3beb6
// port: src/extractors/plugins/go/type-aliases.ts#IN_BLOCK@035005f2c221
pub fn aliases<'t>(text: &Text<'t>) -> Vec<Named<'t>> {
    let mut all = Vec::new();
    let mut in_block = false;
    for row in 0..text.count() {
        let line = text.raw(row);
        let found = if in_block {
            if line.starts_with(')') {
                in_block = false;
                continue;
            }
            js_regex!(r"^\s+([A-Za-z_]\w*)\s*=\s*([*\w.[\]]+)\s*(?:\/\/.*)?$").exec(line, 0)
        } else if !line.starts_with("type") {
            continue;
        } else if opens_block(line) {
            in_block = true;
            continue;
        } else {
            js_regex!(r"^type\s+([A-Za-z_]\w*)\s*=\s*([*\w.[\]]+)\s*(?:\/\/.*)?$").exec(line, 0)
        };
        all.extend(found.and_then(|found| Some(Named { name: found.get(1)?, of: found.get(2)?, line: row as u32 + 1 })));
    }
    all
}

fn opens_block(line: &str) -> bool {
    js_regex!(r"^type\s*\(\s*$").test(line)
}

/// `type Clubs []*Club`, `type Feed chan *Club`, alone or in a group. One with type parameters is left out.
///
// port: src/extractors/plugins/go/collection-types.ts#extractGoCollectionTypes@1719bd231e8f
// port: src/extractors/plugins/go/collection-types.ts#SINGLE@18b2dbfab7d6
// port: src/extractors/plugins/go/collection-types.ts#IN_BLOCK@a0cffa3397f3
pub fn collections<'t>(text: &Text<'t>) -> Vec<Named<'t>> {
    let mut all = Vec::new();
    let mut in_block = false;
    for row in 0..text.count() {
        if !in_block && !text.raw(row).starts_with("type") {
            continue;
        }
        let line = trim_end(text.blanked(row));
        let found = if in_block {
            if line.starts_with(')') {
                in_block = false;
                continue;
            }
            js_regex!(r"^(?:\t| {1,4})(?![\t ])([A-Za-z_]\w*)\s*(?:=\s*)?((?:\[[^\]]*\]|map\s*\[|chan\b|<-\s*chan\b).*)$").exec(line, 0)
        } else if opens_block(line) {
            in_block = true;
            continue;
        } else {
            let found = js_regex!(r"^type\s+([A-Za-z_]\w*)\s*(?:=\s*)?((?:\[[^\]]*\]|map\s*\[|chan\b|<-\s*chan\b).*)$").exec(line, 0);
            found.filter(|found| !lists_type_parameters(found.get(2).unwrap_or_default()))
        };
        all.extend(found.and_then(|found| Some(Named { name: found.get(1)?, of: trim(found.get(2)?), line: row as u32 + 1 })));
    }
    all
}

/// `[T any] []T`: a constraint or a second name stands in the bracket, and no length.
///
// port: src/extractors/plugins/go/collection-types.ts#typeParameterList@0f2e8f77edfa
fn lists_type_parameters(of: &str) -> bool {
    let list = of.strip_prefix('[').and_then(|rest| rest.split_once(']'));
    list.is_some_and(|(list, _)| trim(list).contains(|c| c == ',' || model::is_space(c)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(source: &str, read: fn(&Text) -> Vec<String>) -> Vec<String> {
        with_text(source, read)
    }

    fn tell(all: Vec<Named>) -> Vec<String> {
        all.iter().map(|named| format!("{} {} {}", named.line, named.name, named.of)).collect()
    }

    #[test]
    fn another_name_of_a_type_is_told_and_a_new_type_is_not() {
        let source = "type Repo = store.Clubs // all\ntype Club store.Club\ntype (\n\tA = *Car\n\tB Car\n)\n\tC = Car\ntype D = map[string]Car\ntype E = []Car";
        assert_eq!(told(source, |text| tell(aliases(text))), ["1 Repo store.Clubs", "4 A *Car", "8 D map[string]Car", "9 E []Car"]);
    }

    #[test]
    fn a_collection_with_a_name_is_told() {
        let source = "type Clubs []*Club // \"x\"\ntype Set[T any] []T\ntype Grid [3]Club\ntype Kits=map [string] Kit\ntype (\n\tFeed <-chan *Club `x`\n\t\tNo []Club\n\tSet[T any] []T\n)\n\tLate []Club\ntype Pass chan Kick\ntype Two[A,B] []A";
        let all = ["1 Clubs []*Club", "3 Grid [3]Club", "4 Kits map [string] Kit", "6 Feed <-chan *Club `x`", "8 Set [T any] []T", "11 Pass chan Kick"];
        assert_eq!(told(source, |text| tell(collections(text))), all);
    }
}
