//! The final ids of the functions of a file, asked by the name, the line and the column that a link states
//! (`src/core/owner-paths.ts`).

use super::owner_index::{has_block, owner_nodes, Columns};
use super::symbol_index::MemberNames;
use crate::groups::Groups;
use crate::Cx;
use link_api::Text;
use model::{ClassInfo, FileId};

/// The functions that a file declares, each with the id it gets last. It has none where every id is the name itself.
#[derive(Default)]
pub(crate) struct OwnerFunctions {
    /// In the order of the source.
    declared: Vec<Declared>,
    /// Their places in `declared` by their names.
    named: Option<Groups<u32>>,
}

struct Declared {
    line: u32,
    end_line: u32,
    columns: Option<Columns>,
    /// Another function of the name starts on its line at another column.
    is_twin: bool,
    name: Text,
    symbol: Text,
}

impl Declared {
    /// On a line where other functions start or end too, a place is held only between the columns of the function.
    fn holds(&self, line: u32, column: Option<u32>) -> bool {
        let (Some(column), Some(Columns { start, end: Some(end) })) = (column, self.columns) else { return true };
        (self.line < line || start <= column) && (line < self.end_line || column < end)
    }

    /// What of two around a place is the inner one: that which starts last.
    fn start(&self) -> (u32, u32) {
        (self.line, self.columns.map_or(0, |at| at.start))
    }
}

impl OwnerFunctions {
    fn named(&self, name: Text) -> impl DoubleEndedIterator<Item = &Declared> {
        self.named.iter().flat_map(move |named| named.of(name)).map(|at| &self.declared[at as usize])
    }

    /// The functions of the name that start on the line and that only their columns tell apart.
    fn twins_at(&self, name: Text, line: u32) -> impl DoubleEndedIterator<Item = (&Declared, Columns)> {
        let twin = move |own: &'_ Declared| own.columns.filter(|_| own.is_twin && own.line == line);
        self.named(name).filter_map(move |own| Some((own, twin(own)?)))
    }
}

impl<'r> Cx<'r, '_> {
    /// The ids of the functions of the file. `None` where each is its name.
    fn owner_functions(self, file: FileId) -> Option<&'r OwnerFunctions> {
        let analysis = self.run.analysis(file);
        if !self.owner_index(analysis).nested {
            return None;
        }
        Some(self.caches.owner_functions.of(self.run, file, || {
            let nodes = owner_nodes(self.run, analysis, &MemberNames::of(self.run, analysis));
            let functions = nodes.into_iter().filter(|node| node.class.is_none());
            let declared = functions.map(|node| Declared {
                line: node.line,
                end_line: node.end_line,
                columns: node.columns,
                is_twin: node.stated.twins,
                name: node.name,
                symbol: node.symbol,
            });
            let declared: Vec<Declared> = declared.collect();
            let named = Groups::new((0..).zip(&declared).map(|(at, own)| (own.name, at)).collect());
            OwnerFunctions { declared, named: Some(named) }
        }))
    }

    /// The final id of the function that starts on the line: by its name, and by its column where several of the name start
    /// there. Else that of the function there which ends with the name, of a class, or of a member that the one class of its
    /// name does not list. Else the name.
    /// It is `functionSymbol` of `ownerIndex`.
    pub(crate) fn function_symbol(self, file: FileId, name: Text, line: u32, column: Option<u32>) -> Text {
        let Some(owners) = self.owner_functions(file) else { return name };
        // The last twin at the column, as one map by name, line and column would keep.
        let twin = column.and_then(|column| owners.twins_at(name, line).rfind(|(_, at)| at.start == column)).map(|(own, _)| own);
        let first = || owners.named(name).find(|own| own.line == line);
        if let Some(exact) = twin.or_else(first) {
            return exact.symbol;
        }
        let texts = &self.run.texts;
        // A leaf name at the line of a declaration: the function that starts there.
        let leaf = bare_symbol(texts.get(name));
        let ends_with_it = |name: &str| name == leaf || name.strip_suffix(leaf).is_some_and(|before| before.ends_with('.'));
        let from = owners.declared.partition_point(|own| own.line < line);
        let at_line = owners.declared[from..].iter().take_while(|own| own.line == line);
        let spelled = |own: &&Declared| ends_with_it(texts.get(own.name)) || ends_with_it(bare_symbol(texts.get(own.symbol)));
        if let Some(own) = { at_line }.find(spelled) {
            return own.symbol;
        }
        let of_name = |name: Text| self.blocks_named(file, name);
        if of_name(name).any(|class| class.line == line) {
            return self.class_path(file, name, line);
        }
        // A member the file's functions do not list is `Class.member` of the one class of that name.
        let Some((owner, member)) = texts.get(name).split_once('.').filter(|(owner, _)| !owner.is_empty()) else { return name };
        let mut owners = texts.find(owner).into_iter().flat_map(|owner| of_name(owner).map(move |class| (owner, class.line)));
        match (owners.next(), owners.next()) {
            (Some((owner, line)), None) => texts.keep(&format!("{}.{member}", texts.get(self.class_path(file, owner, line)))),
            _ => name,
        }
    }

    /// How many functions of the name start on the line.
    /// It is `functionsAt` of `ownerIndex`.
    pub(crate) fn functions_at(self, file: FileId, name: Text, line: u32) -> usize {
        self.owner_functions(file).map_or(1, |owners| match owners.twins_at(name, line).count() {
            0 => owners.named(name).any(|own| own.line == line).into(),
            twins => twins,
        })
    }

    /// The final id of the innermost function of the name that holds the place, else that of the first class of the name around
    /// it, else the name.
    /// It is `functionContaining` of `ownerIndex`.
    pub(crate) fn function_containing(self, file: FileId, name: Text, line: u32, column: Option<u32>) -> Text {
        let Some(owners) = self.owner_functions(file) else { return name };
        let around = owners.named(name).filter(|own| own.line <= line && line <= own.end_line);
        let inner = |best: Option<&Declared>, own: &Declared| best.is_none_or(|best| own.start() > best.start());
        let (mut held, mut named) = (None, None);
        for own in around {
            if own.holds(line, column) && inner(held, own) {
                held = Some(own);
            }
            if inner(named, own) {
                named = Some(own);
            }
        }
        if let Some(function) = held.or(named) {
            return function.symbol;
        }
        let class = self.blocks_named(file, name).find(|class| class.line <= line && line <= class.end_line);
        class.map_or(name, |class| self.class_path(file, name, class.line))
    }

    /// The classes of the name that have lines of their own in the file.
    fn blocks_named(self, file: FileId, name: Text) -> impl Iterator<Item = &'r ClassInfo> {
        let model = self.run.model();
        self.class_parts_named(file).of(name).map(|class| class.of(model)).filter(|class| has_block(model, class))
    }

    fn class_path(self, file: FileId, name: Text, line: u32) -> Text {
        self.owner_index(self.run.analysis(file)).path_at(name, line)
    }
}

/// The name that a symbol answers to without the types of its parameters (`Squad.pick(int)`) or the condition it is built under
/// (`Club.save#unix`). A private member keeps its `#` (`Club.#secret`): it starts the last part of the name.
// port: src/core/owner-paths.ts#bareSymbol@d63573503544
fn bare_symbol(symbol: &str) -> &str {
    let condition = symbol.rsplit_once('#').filter(|(before, _)| !before.is_empty() && !before.ends_with('.'));
    let base = condition.map_or(symbol, |(before, _)| before);
    match base.split_once('(') {
        Some((name, _)) if !name.is_empty() && base.ends_with(')') => name,
        _ => base,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, functions, with_run, Given};

    /// Asks about the one file of a language whose classes hold what is written in them.
    fn in_file(holds: &str, ask: impl FnOnce(&dyn Fn(&str) -> Text, &dyn Fn(Text) -> String, Cx, FileId)) {
        let given = Given { language: "java", stated: r#""lexicalClassRanges":true"#, files: &[("src/club.java", holds)], ..Given::default() };
        with_run(given, |cx| ask(&|name| cx.name(name), &|id| cx.run.texts.get(id).to_string(), cx, cx.file_of("src/club.java")));
    }

    fn placed(name: &str, lines: [u32; 2], [start, end]: [u32; 2]) -> String {
        function(name, lines, &format!(r#""column":{start},"endColumn":{end}"#))
    }

    #[test]
    fn columns_tell_the_functions_of_one_name_and_line_apart() {
        let pairs = [placed("home", [1, 1], [1, 40]), placed("pick", [1, 1], [5, 20]), placed("away", [1, 1], [50, 90]), placed("pick", [1, 1], [60, 70])];
        in_file(&functions(&pairs), |name, id, cx, file| {
            let at = |column| id(cx.function_symbol(file, name("pick"), 1, column));
            assert_eq!([at(Some(5)), at(Some(60))], ["home.pick", "away.pick"]);
            assert_eq!([at(None), at(Some(7))], ["home.pick"; 2], "the first one, where no column says which");
            assert_eq!([cx.functions_at(file, name("pick"), 1), cx.functions_at(file, name("home"), 1), cx.functions_at(file, name("rest"), 1)], [2, 1, 0]);
            let around = |column| id(cx.function_containing(file, name("pick"), 1, column));
            assert_eq!([around(Some(19)), around(Some(60)), around(Some(69))], ["home.pick", "away.pick", "away.pick"]);
            assert_eq!([around(Some(20)), around(None)], ["away.pick"; 2], "no one holds it: the one that starts last");
        });
    }

    #[test]
    fn the_inner_one_of_several_around_a_line_holds_it() {
        let league = class("League", [40, 60], &[], "");
        let table = [class("Table", [42, 50], &[], ""), class("Table", [45, 48], &[], "")];
        let functions =
            functions(&[function("save", [1, 30], ""), function("draw", [4, 25], ""), function("save", [5, 20], ""), placed("save", [20, 28], [9, 2])]);
        in_file(&fields(&[&functions, &classes(&[&[league][..], &table].concat())]), |name, id, cx, file| {
            let around = |of: &str, line, column| id(cx.function_containing(file, name(of), line, column));
            assert_eq!([around("save", 2, None), around("save", 6, None), around("save", 20, Some(12))], ["save", "save.draw.save", "save.save"]);
            assert_eq!(around("save", 20, Some(3)), "save.draw.save", "before the column at which the next one starts");
            assert_eq!([around("save", 28, Some(1)), around("save", 28, Some(2))], ["save.save", "save"]);
            assert_eq!([around("Table", 46, None), around("Table", 55, None)], ["League.Table", "Table"], "the first class of the file, not the inner one");
        });
    }

    #[test]
    fn what_starts_nowhere_is_the_function_that_ends_with_the_name_or_the_member_of_the_one_class() {
        let table = class("Table", [2, 9], &[function("rank", [3, 4], "")], "");
        let twice = [class("Kit", [11, 12], &[], ""), class("Kit", [14, 15], &[], "")];
        let all = [&[class("League", [1, 20], &[], ""), table][..], &twice].concat();
        let functions = functions(&[function("run", [30, 39], ""), function("Match.start", [31, 32], "")]);
        in_file(&fields(&[&classes(&all), &functions]), |name, id, cx, file| {
            let at = |of: &str, line| id(cx.function_symbol(file, name(of), line, None));
            assert_eq!(
                [at("Table.rank", 3), at("rank", 3), at("rank(int)", 3), at("ank", 3)],
                ["League.Table.rank", "League.Table.rank", "League.Table.rank", "ank"]
            );
            assert_eq!([at("start", 31), at("start", 32)], ["run.start", "start"]);
            assert_eq!([at("Table", 2), at("Table", 3)], ["League.Table", "Table"]);
            assert_eq!(at("Table.size", 5), "League.Table.size", "a member that nobody lists");
            assert_eq!([at("Kit.size", 11), at("Cup.size", 5), at(".size", 5)], ["Kit.size", "Cup.size", ".size"], "two classes of the name, and none");
        });
    }

    #[test]
    fn a_file_without_owners_knows_only_names() {
        in_file(&functions(&[function("save", [1, 3], ""), function("save", [5, 9], "")]), |name, id, cx, file| {
            assert_eq!(id(cx.function_symbol(file, name("save"), 5, Some(1))), "save");
            assert_eq!(id(cx.function_containing(file, name("save"), 6, None)), "save");
            assert_eq!(cx.functions_at(file, name("nobody"), 77), 1);
        });
    }

    #[test]
    fn a_symbol_goes_without_its_types_and_its_condition() {
        let bare = [
            ("Squad.pick(int)", "Squad.pick"),
            ("Club.save#unix", "Club.save"),
            ("Club.save(Kit)#unix", "Club.save"),
            ("Club.#secret", "Club.#secret"),
            ("#secret", "#secret"),
            ("(kit)", "(kit)"),
            ("pick(int)?", "pick(int)?"),
            ("pick", "pick"),
        ];
        assert!(bare.iter().all(|(symbol, name)| bare_symbol(symbol) == *name));
    }
}
