//! The tables of Diesel that a line names: `club::table`, `club::dsl::club`, and a column's path `club::name.eq(…)`.

use std::borrow::Cow;

use file_program::Forms;
use js_regex::{dynamic, js_regex};
use model::{trim, trim_end};

/// What the lines of a file call the tables of Diesel.
pub struct Tables<'t> {
    /// The names of tables that come from a module `dsl`, and the tables.
    names: Names<'t>,
    /// The tables whose module `dsl` the file names as a whole.
    modules: Vec<&'t str>,
    /// The names of the modules that come from `schema`, and the tables.
    schema: Names<'t>,
    name: Pattern,
    column: Pattern,
}

type Names<'t> = Vec<(Cow<'t, str>, Cow<'t, str>)>;
type Pattern = Option<std::rc::Rc<js_regex::JsRegex>>;

impl<'t> Tables<'t> {
    // port: src/extractors/plugins/rust/data-sources.ts#dieselDslTables@380e089d79f5
    // port: src/extractors/plugins/rust/data-sources.ts#DIESEL_DSL_RE@1ccce2cb3876
    // port: src/extractors/plugins/rust/data-sources.ts#dieselSchemaModules@66ecdc12e16b
    pub fn of(text: &'t str) -> Self {
        let (mut names, mut modules, mut schema) = (Names::new(), Vec::new(), Names::new());
        let (has_dsl, has_schema) = (text.contains("::dsl"), js_regex!(r"\bschema::").test(text));
        if has_dsl || has_schema {
            for written in js_regex!(r"^[^\S\r\n\u2028\u2029]*(?:pub(?:\([^)]*\))?\s+)?use\b[^;]*;", "gm").match_all(text) {
                let written = written.as_str();
                if has_dsl {
                    modules.extend(js_regex!(r"\b([a-z][a-z0-9_]*)::dsl\s*(?=[;,}])", "g").match_all(written).filter_map(|found| found.get(1)));
                    dsl_names(written, &mut names);
                }
                if has_schema {
                    schema_names(written, &mut schema);
                }
            }
        }
        // A name can have a comment with it, which may be no pattern. There the TypeScript stops as well.
        let name = choice_of(&names)
            .map(|names| dynamic(&[r"(?<![\w:.])(", &names, r")\b(?!\s*(?:::|:[^:]|=[^=>]|!))"].concat(), "").expect("the names are a pattern"));
        // The path of a column, and no call nor a longer path.
        let column = choice_of(&schema).map(|names| {
            dynamic(&[r"(?<![\w:.])(", &names, r")::(?!table\b|dsl\b)[a-z_][a-z0-9_]*\b(?!\s*(?:::|\(|!))"].concat(), "").expect("the names are a pattern")
        });
        Tables { names, modules, schema, name, column }
    }

    /// The first table that a line names, and where. What a line declares is no table's use but for `club::table`.
    ///
    // port: src/extractors/plugins/rust/data-sources.ts#dieselTableOn@af8fce82ffda
    // port: src/extractors/plugins/rust/data-sources.ts#DIESEL_TABLE_RE@19c7b1a35f9d
    // port: src/extractors/plugins/rust/data-sources.ts#DIESEL_QUALIFIED_DSL_RE@01e392cb4185
    pub fn on(&self, line: &'t str, declares: bool) -> Option<(Cow<'t, str>, usize)> {
        let own = js_regex!(r"\b([a-z][a-z0-9_]*)::table\b(?!\s*!)").exec(line, 0);
        let own = own.and_then(|found| Some((Cow::Borrowed(found.get(1)?), found.start())));
        if declares {
            return own;
        }
        let named = self.name.as_ref().and_then(|pattern| pattern.exec(line, 0));
        let named = named.and_then(|found| Some((table_of(&self.names, found.get(1)?)?, found.start())));
        let qualified = js_regex!(r"\b(?:([a-z][a-z0-9_]*)::)?dsl::([a-z][a-z0-9_]*)\b(?!\s*::)", "g");
        let qualified = qualified.match_all(line).find_map(|found| {
            let table = found.get(2)?;
            let is_table = found.get(1).map_or_else(|| self.modules.contains(&table), |module| module == table);
            is_table.then(|| (Cow::Borrowed(table), found.start()))
        });
        [own, named, qualified].into_iter().flatten().min_by_key(|hit| hit.1)
    }

    /// The table of the first column whose path a line has.
    pub fn of_column(&self, line: &str) -> Option<Cow<'t, str>> {
        table_of(&self.schema, self.column.as_ref()?.exec(line, 0)?.get(1)?)
    }
}

fn table_of<'t>(names: &Names<'t>, name: &str) -> Option<Cow<'t, str>> {
    names.iter().find(|known| known.0 == name).map(|known| known.1.clone())
}

/// The names as the choices of a pattern, in the order that they have. None: there is no name.
fn choice_of(names: &Names) -> Option<String> {
    let all: Vec<&str> = names.iter().map(|name| &*name.0).collect();
    (!all.is_empty()).then(|| all.join("|"))
}

/// A name that is there already keeps its place.
fn put<'t>(names: &mut Names<'t>, name: Cow<'t, str>, table: Cow<'t, str>) {
    match names.iter_mut().find(|known| known.0 == name) {
        Some(known) => known.1 = table,
        None => names.push((name, table)),
    }
}

/// The items of `{club, player as p}`, each with its name in the file.
fn items(list: &str) -> impl Iterator<Item = (Cow<'_, str>, Option<Cow<'_, str>>)> {
    list.split(',').map(|item| {
        let item = item.trim_matches(['{', '}']);
        let item = if item.contains(['{', '}']) { Cow::Owned(item.replace(['{', '}'], "")) } else { Cow::Borrowed(item) };
        match item {
            Cow::Borrowed(item) => {
                let (path, name) = parts(item);
                (path.into(), name.map(Cow::from))
            }
            Cow::Owned(item) => {
                let (path, name) = parts(&item);
                (path.to_string().into(), name.map(|name| name.to_string().into()))
            }
        }
    })
}

/// `club as c` in its two parts.
fn parts(item: &str) -> (&str, Option<&str>) {
    let parts = js_regex!(r"\s+as\s+").split(trim(item), Some(2));
    let mut parts = parts.into_iter().flatten();
    (parts.next().unwrap_or_default(), parts.next())
}

/// `use schema::club::dsl::{id, club}` names the table `club`, and so does `dsl::*`. A column is no table.
fn dsl_names<'t>(written: &'t str, names: &mut Names<'t>) {
    for found in js_regex!(r"\b([a-z][a-z0-9_]*)::dsl::(\*|\{[^}]*\}|[a-z]\w*(?:\s+as\s+\w+)?)", "g").match_all(written) {
        let (Some(table), Some(list)) = (found.get(1), found.get(2)) else { continue };
        if list == "*" {
            put(names, table.into(), table.into());
            continue;
        }
        for (name, alias) in items(list).filter(|item| item.0 == table) {
            put(names, alias.unwrap_or(name), table.into());
        }
    }
}

/// `use crate::schema::{club, player::dsl as p}` names two tables, which the paths of their columns begin with.
fn schema_names<'t>(written: &'t str, names: &mut Names<'t>) {
    for found in js_regex!(r"\bschema::(\{[^}]*\}|[a-z][a-z0-9_]*(?:::dsl)?(?:\s+as\s+[a-z]\w*)?)", "g").match_all(written) {
        for (path, alias) in items(found.get(1).unwrap_or_default()) {
            let table: Cow<str> = match path {
                Cow::Borrowed(path) => first_of(path).into(),
                Cow::Owned(path) => first_of(&path).to_string().into(),
            };
            let name = alias.map_or_else(|| table.clone(), |alias| trim(&alias).to_string().into());
            let is_name = |name: &str| js_regex!(r"^[a-z][a-z0-9_]*$").test(name) && name != "dsl";
            if is_name(&name) && is_name(&table) && table != "self" {
                put(names, name, table);
            }
        }
    }
}

fn first_of(path: &str) -> &str {
    trim(path).split("::").next().unwrap_or_default()
}

/// The call that writes the table at a place of a line: `diesel::update(` of `diesel::update(club)`, or at the end of the line
/// before it.
///
// port: src/extractors/plugins/rust/data-sources.ts#dieselWrite@12c80dd4c41a
// port: src/extractors/plugins/rust/data-sources.ts#DIESEL_WRITE_RE@81746c6e07d6
pub fn written_by<'t>(forms: &Forms<'t>, row: usize, at: usize) -> Option<&'t str> {
    let write = js_regex!(r"\b(insert_into|replace_into|update|delete)\s*\(\s*$");
    let before = &forms.raw[row].text[..at];
    write.first_group(before).or_else(|| {
        let above = trim(before).is_empty().then(|| line_above(forms, row)).flatten()?;
        write.first_group(forms.raw[above].text)
    })
}

/// The last line before this one that is not blank.
pub fn line_above(forms: &Forms, row: usize) -> Option<usize> {
    (0..row).rev().find(|row| !trim_end(forms.raw[*row].text).is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn told(text: &str, lines: &[&str]) -> Vec<String> {
        // The lines live as long as the text, as those of a file do.
        let all = [text, "\n", &lines.join("\n")].concat();
        let tables = Tables::of(&all);
        let first = text.split('\n').count();
        all.split('\n').skip(first).map(|line| tables.on(line, false).map_or("-".to_string(), |(table, at)| format!("{table} {at}"))).collect()
    }

    #[test]
    fn a_table_has_the_name_that_an_import_gives_it() {
        let uses =
            "use a::club::dsl::{id, club as c, {club};\n  pub(crate) use a::{player::dsl::*, car::dsl::car as my_car,\n garage::dsl};\n// use a::cup::dsl::*;";
        assert_eq!(
            told(
                uses,
                &["c.find(1)", "x.club.c, club", "player, c", "my_car", "id", "dsl::garage.first()", "dsl::club", "bay::dsl::bay", "bay::dsl::id", "cup"]
            ),
            ["club 0", "club 10", "player 0", "car 0", "-", "garage 0", "-", "bay 0", "-", "-"]
        );
        assert_eq!(
            told(uses, &["c = 1", "c == 1", "c: u8", "c::x", "c!()", "c => 1", "club::table, c", "c, x::table", "x::table!()"]),
            ["-", "club 0", "-", "-", "-", "club 0", "club 0", "club 0", "-"]
        );
        assert_eq!(told("", &["dsl::club", "a_table", "Club::table"]), ["-", "-", "-"]);
    }

    #[test]
    #[should_panic(expected = "the names are a pattern")]
    fn a_name_that_is_no_pattern_stops() {
        Tables::of("use schema::club::dsl::{id, club as c // the (first\n};");
    }

    #[test]
    fn a_declaration_names_its_table_alone() {
        let tables = Tables::of("use club::dsl::*;");
        assert_eq!((tables.on("fn a(club: club::table)", true), tables.on("use club;", true)), (Some(("club".into(), 11)), None));
    }

    #[test]
    fn a_column_names_its_table() {
        let tables =
            Tables::of("use crate::schema::{club, player::dsl as p, self, dsl, Car, bay as Bay, a{b};\nuse schema::cup::dsl as c;\nuse schema::shirt;");
        let of = |line| tables.of_column(line).unwrap_or_default().into_owned();
        assert_eq!(["club::name.eq(1)", "p::id", "c::id, club::id", "shirt::size", "ab::id"].map(of), ["club", "player", "cup", "shirt", "ab"]);
        assert_eq!(["club::table", "club::name()", "club::a::b", "x.club::name", "bay::id", "dsl::id", "self::id", "car::id"].map(of), [""; 8]);
    }

    #[test]
    fn a_table_is_written_where_a_call_takes_it() {
        with_forms("diesel::update( club)\n insert_into (\n\n   club)\nupdate(club, club)\n club", |forms| {
            assert_eq!(
                [(0, 16), (3, 3), (4, 13), (5, 1), (1, 1)].map(|(row, at)| written_by(forms, row, at)),
                [Some("update"), Some("insert_into"), None, None, None]
            );
        });
    }
}
