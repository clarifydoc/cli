//! The statements that a file makes with xorm, and the chains of GORM that go over lines. A session has no entity of its own:
//! it is what the last call of a chain is given.

use std::borrow::Cow;
use std::rc::Rc;

use file_program::DataSource;
use js_regex::{dynamic, escape, js_regex, JsRegex};
use model::{cut_text, trim, trim_end, trim_start};

use crate::text::Text;

/// The two packages, with what marks a file that uses one, and what its chains look like.
#[derive(Clone, Copy, PartialEq)]
enum Orm {
    Xorm,
    Gorm,
}

impl Orm {
    // port: src/extractors/plugins/go/xorm.ts#XORM@d5e3b6b3bd81
    // port: src/extractors/plugins/go/xorm.ts#GORM@8fddc5eef58b
    fn of(text: &str) -> Option<Orm> {
        let gorm = js_regex!(
            r"gorm\.io\/gorm|jinzhu\/gorm|\*gorm\.DB\b|\b(?:[a-z_]\w*\.)?(?:Unscoped)?D[bB]\(\)\s*\.\s*(?:Where|Model|Table|Select|Raw|Exec|Joins|Preload|Unscoped|First|Find|Create|Save|Delete|Order)\b"
        );
        let xorm = js_regex!(
            r"xorm\.io\/|\bdb\.GetEngine\(|\.NewSession\(\)|\bdb\.(?:Find|Get|GetByID|Count|Exist|Insert|DeleteByID|DeleteBeans|FindAndCount)\b|\bEngineMigration\b|\*xorm\.(?:Engine|Session)\b"
        );
        if gorm.test(text) {
            Some(Orm::Gorm)
        } else {
            xorm.test(text).then_some(Orm::Xorm)
        }
    }

    fn label(self) -> &'static str {
        match self {
            Orm::Xorm => "xorm",
            Orm::Gorm => "GORM",
        }
    }

    /// The calls that end a chain.
    fn verbs(self) -> &'static JsRegex {
        match self {
            Orm::Xorm => {
                js_regex!(r"(?:\.\s*|^\s*)(Find|FindAndCount|Get|Exist|Count|Iterate|Sum|SumInt|Sums|Insert|InsertOne|Update|Delete|Incr|Decr)\s*\(", "g")
            }
            Orm::Gorm => js_regex!(
                r"(?:\.\s*|^\s*)(Find|First|Take|Last|Create|Save|Update|Updates|UpdateColumn|UpdateColumns|Delete|Count|Pluck|Scan|FirstOrCreate|FirstOrInit)\s*\(",
                "g"
            ),
        }
    }

    /// The names of a session.
    fn root(self) -> &'static JsRegex {
        match self {
            Orm::Xorm => js_regex!(r"^(?:db\.GetEngine\(|(?:e|x|sess\w*|session|engine|dbEngine|ss|eng)(?:\.|$))"),
            Orm::Gorm => js_regex!(r"^(?:[A-Za-z_]\w*\.)?\w*(?:db|Db|DB|tx|Tx|orm|conn)\w*(?:\(\))?(?:\.|$)"),
        }
    }

    /// The calls between.
    fn steps(self) -> &'static JsRegex {
        match self {
            Orm::Xorm => js_regex!(
                r"\.\s*(?:Where|And|Or|ID|In|NotIn|Table|Cols|MustCols|AllCols|Select|OrderBy|Desc|Asc|Limit|Join|GroupBy|Having|Distinct|Omit|NoAutoCondition|Unscoped)\s*\("
            ),
            Orm::Gorm => js_regex!(
                r"\.\s*(?:Where|Not|Or|Model|Table|Select|Omit|Order|Limit|Offset|Group|Having|Joins|Preload|Unscoped|Debug|Session|WithContext|Distinct|Clauses)\s*\("
            ),
        }
    }

    /// The call that names the entity or the table.
    fn model(self) -> &'static JsRegex {
        match self {
            Orm::Xorm => js_regex!(r#"\.\s*Table\s*\(\s*("[\w.]+"|&?[A-Za-z_][\w.]*(?:\{\})?|new\(\s*[\w.]+\s*\))"#),
            Orm::Gorm => js_regex!(r#"(?:^|\.)\s*(?:Model|Table)\s*\(\s*("[\w.]+(?:\s+(?:[Aa][Ss]\s+)?\w+)?"|&?[A-Za-z_][\w.]*\s*\{?|new\(\s*[\w.]+\s*\))"#),
        }
    }

    fn reads(self, verb: &str) -> bool {
        match self {
            Orm::Xorm => matches!(verb, "Find" | "FindAndCount" | "Get" | "GetByID" | "Exist" | "Count" | "Iterate" | "Sum" | "SumInt" | "Sums"),
            Orm::Gorm => matches!(verb, "Find" | "First" | "Take" | "Last" | "Count" | "Pluck" | "Scan"),
        }
    }

    fn statement<'t>(self, verb: &str, entity: Option<Cow<'t, str>>, row: usize) -> DataSource<'t> {
        let entity = entity.filter(|entity| !entity.is_empty());
        DataSource {
            kind: "database",
            name: [self.label(), ": ", verb].concat().into(),
            target: entity.clone(),
            entity,
            access: Some(if self.reads(verb) { "read" } else { "write" }),
            line: row as u32 + 1,
            ..DataSource::default()
        }
    }
}

/// The statements that chains make. A file that uses GORM has none of xorm's.
///
// port: src/extractors/plugins/go/xorm.ts#extractXormDataSources@421bd1523921
pub fn statements<'t>(text: &Text<'t>) -> Vec<DataSource<'t>> {
    let orm = Orm::of(text.forms.text);
    let mut all = orm.map(|orm| chains(text, orm)).unwrap_or_default();
    if orm != Some(Orm::Gorm) {
        built(text, &mut all);
    }
    all
}

/// The statements that xorm's builder of SQL makes: `builder.Delete(cond).From("club_player")`.
///
// port: src/extractors/plugins/go/xorm.ts#extractBuilderStatements@ec80388395d0
fn built<'t>(text: &Text<'t>, all: &mut Vec<DataSource<'t>>) {
    let whole = text.forms.text;
    if !js_regex!(r#""xorm\.io\/builder""#).test(whole) {
        return;
    }
    for found in js_regex!(r"\bbuilder\.(Select|Insert|Update|Delete)\s*\(", "g").match_all(whole) {
        let verb = found.get(1).unwrap_or_default();
        let Some(table) = named_table(whole, found.end() - 1) else { continue };
        all.push(DataSource {
            kind: "database",
            name: ["xorm builder: ", verb].concat().into(),
            target: Some(table.into()),
            entity: Some(table.into()),
            access: Some(if verb == "Select" { "read" } else { "write" }),
            line: text.forms.row_of(found.start()) as u32 + 1,
            ..DataSource::default()
        });
    }
}

/// The table that one of the next calls of a builder names. `open` is the bracket of its first call.
fn named_table(text: &str, mut open: usize) -> Option<&str> {
    for _ in 0..6 {
        let end = bracket_end(text, open)?;
        let next = js_regex!(r"^\s*\.\s*([A-Za-z]\w*)\s*\(").exec(cut_text(&text[end + 1..], 199), 0)?;
        open = end + next.end();
        if matches!(next.get(1), Some("From" | "Into")) {
            return js_regex!(r#"^\(\s*"`?([A-Za-z_][\w.]*)`?(?:\s+(?:AS\s+)?\w+)?""#, "i").first_group(cut_text(&text[open..], 80));
        }
    }
    None
}

/// Where the round bracket ends that stands at a place.
///
// port: src/extractors/plugins/go/xorm.ts#closeParen@963ea960b802
fn bracket_end(text: &str, open: usize) -> Option<usize> {
    let (mut depth, mut at) = (0, open);
    loop {
        at += text.as_bytes()[at..].iter().position(|byte| matches!(byte, b'"' | b'`' | b'(' | b')'))?;
        match text.as_bytes()[at] {
            b'(' => depth += 1,
            b')' => depth -= 1,
            quote => at += 1 + text.as_bytes()[at + 1..].iter().position(|byte| *byte == quote)?,
        }
        if depth == 0 {
            return Some(at);
        }
        at += 1;
    }
}

// port: src/extractors/plugins/go/xorm.ts#extractOrmChains@8d87c220165e
fn chains<'t>(text: &Text<'t>, orm: Orm) -> Vec<DataSource<'t>> {
    let mut all = Vec::new();
    let held = if orm == Orm::Gorm { held_chains(text, orm) } else { Vec::new() };
    for row in 0..text.count() {
        let line = without_comment(text, row);
        if !line.contains('(') {
            continue;
        }
        if orm == Orm::Xorm {
            called_by_name(text, row, line, &mut all);
        }
        for found in orm.verbs().match_all(line) {
            // A verb at the start of its line belongs to a chain whose last line ends with a point.
            let goes_on = !trim_start(found.as_str()).starts_with('.');
            if goes_on && !(row > 0 && trim_end(without_comment(text, row - 1)).ends_with('.')) {
                continue;
            }
            let at = if goes_on { found.end() - trim_start(found.as_str()).len() } else { found.start() };
            let chain = chain_before(text, row, at);
            let model = js_regex!(r"^([a-z_]\w*)(?:\.|$)").first_group(&*chain).and_then(|name| held_model(&held, name, row));
            if model.is_none() && !orm.root().test(&*chain) && !orm.steps().test(&*chain) && !(orm == Orm::Xorm && is_session(text, &chain, row)) {
                continue;
            }
            // `db.Find[Club](ctx, …)` is a call by name.
            if orm == Orm::Xorm && chain == "db" {
                continue;
            }
            let given = first_argument(&line[found.end()..]);
            let model = orm.model().first_group(&*chain).or(model.flatten());
            let entity = model.and_then(|model| entity(text, trim(model), row)).or_else(|| given.and_then(|given| entity(text, given, row)));
            let entity = entity.filter(|name| !name.is_empty()).map(|name| own_table(text, &name).map_or(name, Cow::Owned));
            all.push(orm.statement(found.get(1).unwrap_or_default(), entity, row));
        }
    }
    all
}

/// The functions that a project has for all entities: `db.Find[Club](ctx, options)`, `db.Insert(ctx, club)`.
fn called_by_name<'t>(text: &Text<'t>, row: usize, line: &'t str, all: &mut Vec<DataSource<'t>>) {
    if !line.contains("db.") {
        return;
    }
    let with_type = js_regex!(r"\bdb\.(Find|Get|GetByID|Count|Exist|DeleteByID|FindAndCount)\s*\[\s*(?:\*?[A-Za-z_]\w*\.)?\*?([A-Z]\w*)\s*\]\s*\(", "g");
    for found in with_type.match_all(line) {
        all.push(Orm::Xorm.statement(found.get(1).unwrap_or_default(), found.get(2).map(Cow::Borrowed), row));
    }
    let with_entity = js_regex!(r"\bdb\.(Insert|DeleteBeans|TruncateBeans)\s*\(\s*ctx\s*,\s*(&?[A-Za-z_][\w.]*(?:\{)?|new\(\s*[\w.]+\s*\))", "g");
    for found in with_entity.match_all(line) {
        let verb = if found.get(1) == Some("Insert") { "Insert" } else { "Delete" };
        all.push(Orm::Xorm.statement(verb, entity(text, found.get(2).unwrap_or_default(), row), row));
    }
}

/// What a line does to the local variables that hold a chain.
enum Held<'t> {
    /// A function begins: none of them lives on.
    Function,
    /// The variable holds a chain, with the model that this line names.
    Chain(&'t str, Option<Cow<'t, str>>),
    /// The variable holds something else.
    Other(&'t str),
}

impl Held<'_> {
    fn is_of(&self, name: &str) -> bool {
        matches!(self, Held::Chain(of, _) | Held::Other(of) if *of == name)
    }
}

/// The local variables that hold a chain which is not finished: `s := Db().Table("clubs")`, then `s = s.Where(…)`.
///
// port: src/extractors/plugins/go/xorm.ts#builderLocals@7f2413ca61a8
fn held_chains<'t>(text: &Text<'t>, orm: Orm) -> Vec<(usize, Held<'t>)> {
    let mut all: Vec<(usize, Held)> = Vec::new();
    for row in 0..text.count() {
        if js_regex!(r"^func\b").test(text.raw(row)) {
            all.push((row, Held::Function));
            continue;
        }
        let line = without_comment(text, row);
        let Some(found) = line.contains('=').then(|| js_regex!(r"^\s*([a-z_]\w*)\s*:?=\s*(.+)$").exec(line, 0)).flatten() else { continue };
        let name = found.get(1).unwrap_or_default();
        let mut value = Cow::Borrowed(trim(found.get(2).unwrap_or_default()));
        for next in row + 1..text.count().min(row + 12) {
            if !value.ends_with('.') {
                break;
            }
            value += trim(without_comment(text, next));
        }
        let is_known = all.iter().any(|(_, held)| held.is_of(name));
        let goes_on = || is_known && value.strip_prefix(name).is_some_and(|rest| trim_start(rest).starts_with('.'));
        if !orm.root().test(&*value) && !goes_on() {
            if is_known {
                all.push((row, Held::Other(name)));
            }
            continue;
        }
        // One that a verb ends is a statement of its own.
        if !orm.verbs().test(value.find('.').map_or(&*value, |at| &value[at..])) {
            let model = orm.model().first_group(&*value).map(|model| trim(model).to_owned().into());
            all.push((row, Held::Chain(name, model)));
        }
    }
    all
}

/// The model of the chain that a variable holds on a line. None: it holds no chain. Some(None): no line names the model.
///
// port: src/extractors/plugins/go/xorm.ts#builderModel@4d56c1481718
fn held_model<'h>(all: &'h [(usize, Held)], name: &str, row: usize) -> Option<Option<&'h str>> {
    let before = &all[..all.partition_point(|(at, _)| *at < row)];
    let mut is_held = false;
    for (_, held) in before.iter().rev() {
        match held {
            Held::Function => break,
            Held::Other(_) if held.is_of(name) => break,
            Held::Chain(_, model) if held.is_of(name) => {
                is_held = true;
                if model.is_some() {
                    return Some(model.as_deref());
                }
            }
            _ => {}
        }
    }
    is_held.then_some(None)
}

/// Whether the function declares the first name of a chain as a session.
///
// port: src/extractors/plugins/go/xorm.ts#sessionTyped@a9793b79d18f
fn is_session(text: &Text, chain: &str, row: usize) -> bool {
    let Some(name) = js_regex!(r"^([a-z_]\w*)(?:\.|$)").first_group(chain) else { return false };
    let mut declared = None;
    for line in lines_up(text, row, 200) {
        if line.contains(name) {
            if let Some(found) = declared
                .get_or_insert_with(|| {
                    dynamic(&[r"(?:\(|,|\bvar)\s*", name, r"\s+(\*?[\w.]+)|\b", name, r"\s*:?=\s*(?:[\w.]+\.)?(?:NewSession|NewEngine)\("].concat(), "")
                        .expect("a name is a pattern")
                })
                .exec(line, 0)
            {
                return found.get(1).is_none_or(|of| js_regex!(r"\*?xorm\.(?:Session|Engine|EngineGroup|Interface)\b|\bdb\.Engine\b").test(of));
            }
        }
        if js_regex!(r"^func\b").test(line) {
            break;
        }
    }
    false
}

/// A line and at most `most` in all, upwards.
fn lines_up<'a, 't>(text: &'a Text<'t>, row: usize, most: usize) -> impl Iterator<Item = &'t str> + use<'a, 't> {
    (0..=row).rev().take(most).map(|row| without_comment(text, row))
}

/// A line up to its first `//`, also where a U+2028 stands behind it and `Text::cut` leaves both.
///
// port: src/extractors/plugins/go/xorm.ts#stripComment@5d18093701b1
fn without_comment<'t>(text: &Text<'t>, row: usize) -> &'t str {
    let line = text.cut(row, row + 1).0;
    line.split_once("//").map_or(line, |(before, _)| before)
}

/// How many more brackets a text opens than it closes, outside of strings.
///
// port: src/extractors/plugins/go/xorm.ts#unclosed@721df3c0dc98
pub fn opened(text: &str) -> i32 {
    if !text.contains(['(', '[', '{', ')', ']', '}']) {
        return 0;
    }
    let code = js_regex!(r#""(?:[^"\\]|\\.)*"|`[^`]*`"#, "g").replace(text, "\"\"");
    code.bytes().map(|byte| i32::from(matches!(byte, b'(' | b'[' | b'{')) - i32::from(matches!(byte, b')' | b']' | b'}'))).sum()
}

/// The chain that the call at a place of a line goes on, without its spaces, from the lines above as well.
///
// port: src/extractors/plugins/go/xorm.ts#chainBefore@d4080a2d429e
fn chain_before<'t>(text: &Text<'t>, row: usize, at: usize) -> Cow<'t, str> {
    let mut all = Cow::Borrowed(&without_comment(text, row)[..at]);
    for above in (row.saturating_sub(39)..row).rev() {
        let line = trim_end(without_comment(text, above));
        if line.is_empty() && trim_start(text.raw(above)).starts_with("//") {
            continue;
        }
        // A call whose arguments have lines of their own goes on where it opens.
        if (!line.ends_with('.') || row - above >= 16) && opened(&all) >= 0 {
            break;
        }
        all = [line, trim_start(&all)].concat().into();
    }
    let end = trim_end(&all).strip_suffix('.').map_or(all.len(), str::len);
    let start = chain_start(&all[..end]);
    let chain = match all {
        Cow::Borrowed(all) => Cow::Borrowed(&all[start..end]),
        Cow::Owned(all) => Cow::Owned(all[start..end].to_owned()),
    };
    if !chain.contains(char::is_whitespace) && !chain.contains('\u{feff}') {
        return chain;
    }
    js_regex!(r#"("[^"]*"|`[^`]*`)|\s+"#, "g").replace_with(&*chain, |found| found.get(1).unwrap_or_default().to_owned()).into()
}

/// Where the chain begins that a text ends with: behind the last character that is no part of it.
fn chain_start(text: &str) -> usize {
    let mut depth = 0;
    for (at, char) in text.char_indices().rev() {
        let is_part = match char {
            ')' | ']' => {
                depth += 1;
                true
            }
            '(' | '[' => {
                depth -= 1;
                depth >= 0
            }
            _ if depth > 0 || char == '.' || char == '_' || char.is_ascii_alphanumeric() => true,
            _ => trim(char.encode_utf8(&mut [0; 4])).is_empty() && (trim_end(&text[..at]).ends_with('.') || trim_start(&text[at..]).starts_with('.')),
        };
        if !is_part {
            return at + char.len_utf8();
        }
    }
    0
}

/// The table that a struct of the file says itself with a method `TableName`. One with columns is a model and keeps its name.
///
// port: src/extractors/plugins/go/xorm.ts#tableNameOverride@7caaf0bfb01d
fn own_table(text: &Text, name: &str) -> Option<String> {
    let whole = text.forms.text;
    if !whole.contains("TableName") {
        return None;
    }
    let name = escape(name);
    let method = [r"^func\s*\(\s*(?:\w+\s+)?\*?\s*", &name, r"\s*\)\s*TableName\s*\(\s*\)\s*string\s*\{"].concat();
    let method = dynamic(&method, "").expect("a name is a pattern");
    let row = (0..text.count()).find(|row| text.raw(*row).contains("TableName") && method.test(text.raw(*row)))?;
    let body = js_regex!(r"\/\/.*$", "gm").replace(text.forms.rows(whole, row, row + 4), "");
    let table = js_regex!(r#"\{\s*return\s+"([^"\\]+)"\s*\}"#).first_group(&*body)?;
    let declared = dynamic(&[r"^type\s+", &name, r"\s+struct\b"].concat(), "").expect("a name is a pattern");
    let start = (0..text.count()).find(|row| text.raw(*row).starts_with("type") && declared.test(text.raw(*row)));
    let mut fields = start.into_iter().flat_map(|start| start + 1..text.count()).map(|row| text.raw(row)).take_while(|line| !line.starts_with('}'));
    let has_columns = fields.any(|line| js_regex!(r#"`[^`]*\b(?:xorm|gorm):""#).test(line));
    (!has_columns).then(|| table.to_owned())
}

/// The first argument of a call: `&clubs`, `club`, `&Club{`, `new(Club)`.
///
// port: src/extractors/plugins/go/xorm.ts#firstArg@afff51e8d421
fn first_argument(text: &str) -> Option<&str> {
    js_regex!(r"^\s*(new\(\s*[\w.]+\s*\)|&?[A-Za-z_][\w.]*\s*\{?)").first_group(text).map(trim)
}

/// The entity that an argument names, for a variable by its declaration in the function.
///
// port: src/extractors/plugins/go/xorm.ts#entityOfArg@c71b798b614a
fn entity<'t>(text: &Text<'t>, argument: &str, row: usize) -> Option<Cow<'t, str>> {
    let owned = |name: &str| Some(name.to_owned().into());
    if let Some(table) = js_regex!(r#"^"([\w.]+)(?:\s+(?:[Aa][Ss]\s+)?\w+)?"$"#).first_group(argument) {
        return owned(table.rsplit('.').next().unwrap_or_default());
    }
    let literal = js_regex!(r"^&?(?:[a-z_]\w*\.)?([A-Za-z_]\w*)\s*\{").first_group(argument);
    if let Some(name) = literal.or_else(|| js_regex!(r"^new\(\s*(?:[a-z_]\w*\.)?([A-Za-z_]\w*)\s*\)$").first_group(argument)) {
        return owned(name);
    }
    let name = js_regex!(r"^&?([a-z_]\w*)$").first_group(argument)?;
    for line in lines_up(text, row, 120) {
        if let Some(found) = declared_type(line, name) {
            return Some(found.into());
        }
        if js_regex!(r"^func\b").test(line) {
            break;
        }
    }
    None
}

/// The type of what a name holds, one of it where it holds several, by a line that declares it.
///
// port: src/extractors/plugins/go/xorm.ts#declaredType@7b02a3bc58d3
// port: src/extractors/plugins/go/xorm.ts#TYPE@6d7a02247431
fn declared_type<'t>(line: &'t str, name: &str) -> Option<&'t str> {
    const TYPE: &str = r"(?:\[\]|\*|\[\]\*)*(?:[a-z_]\w*\.)?([A-Z]\w*)";
    if !line.contains(name) {
        return None;
    }
    let of = |made: Result<Rc<JsRegex>, js_regex::Error>| made.expect("a name is a pattern").first_group(line);
    of(dynamic(&[r"\b", name, r"\s*:=\s*&?(?:\[\]\*?)?(?:[a-z_]\w*\.)?([A-Z]\w*)\s*\{"].concat(), ""))
        .or_else(|| of(dynamic(&[r"\b", name, r"\s*:=\s*new\(\s*(?:[a-z_]\w*\.)?([A-Z]\w*)\s*\)"].concat(), "")))
        .or_else(|| of(dynamic(&[r"\b", name, r"\s*:=\s*make\(\s*", TYPE].concat(), "")))
        .or_else(|| of(dynamic(&[r"\bvar\s+", name, r"\s+", TYPE].concat(), "")))
        .or_else(|| of(dynamic(&[r"[(,]\s*", name, r"\s+", TYPE, r"\s*[,)]"].concat(), "")))
        .or_else(|| of(dynamic(&[r"^func\s*\(\s*", name, r"\s+\*?(?:[a-z_]\w*\.)?([A-Z]\w*)\s*\)"].concat(), "")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    /// `line verb target access` of each statement.
    fn read(lines: &[&str]) -> Vec<String> {
        with_text(&lines.join("\n"), |text| {
            let told = |of: &DataSource| format!("{} {} {} {}", of.line, of.name, of.target.as_deref().unwrap_or("-"), of.access.unwrap_or("-"));
            statements(text).iter().map(told).collect()
        })
    }

    #[test]
    fn a_session_is_told_by_what_it_is_given() {
        let source = [
            "import \"xorm.io/xorm\"",
            "func Clubs(ctx context.Context, club *models.Club, s *xorm.Session) {",
            "\tplayers := make([]*Player, 0)",
            "\tdb.GetEngine(ctx).Where(\"id = ?\", id).Find(&players)",
            "\tsess.Cols(",
            "\t\t\"name\",",
            "\t).",
            "\t\t// why",
            "\t\tWhere(\"a\").",
            "\t\tUpdate(club)",
            "\ts.Table(\"league.match\").Get(&row)",
            "\ts.Insert(new(models.Car))",
            "\tshelf.Get(\"a\")",
            "\tdb.Find[models.Garage](ctx, options)",
            "\tdb.Insert(ctx, &Report{Name: name})",
            "\tdb.DeleteBeans(ctx, club)",
            "\tother.ID(1).Delete(what)",
            "}",
        ];
        let expected = [
            "4 xorm: Find Player read",
            "10 xorm: Update Club write",
            "11 xorm: Get match read",
            "12 xorm: Insert Car write",
            "14 xorm: Find Garage read",
            "15 xorm: Insert Report write",
            "16 xorm: Delete Club write",
            "17 xorm: Delete - write",
        ];
        assert_eq!(read(&source), expected);
    }

    #[test]
    fn a_struct_says_its_table_itself() {
        let method = "func (c *Club) TableName() string {\n\treturn \"clubs_v2\" // all\n}";
        let statement = "func f(ctx context.Context, c *Club) { db.GetEngine(ctx).ID(1).Get(c) }";
        assert_eq!(read(&["type Club struct {", "\tID int", "}", method, statement]), ["7 xorm: Get clubs_v2 read"]);
        assert_eq!(read(&["type Club struct {", "\tID int `xorm:\"pk\"`", "}", method, statement]), ["7 xorm: Get Club read"]);
    }

    #[test]
    fn a_variable_holds_a_chain_of_gorm() {
        let source = [
            "import \"gorm.io/gorm\"",
            "func a() {",
            "\ts := UnscopedDb().Table(\"matches m\").",
            "\t\tSelect(\"m.*\")",
            "\ts = s.Where(\"a\")",
            "\ts.Scan(&rows)",
            "\ts = other",
            "\ts.Scan(&rows)",
            "\tDb().Model(&Club{}).UpdateColumn(\"a\", 1)",
            "\terr := Db().Create(&x).Error",
            "}",
            "func b() {",
            "\ts.Scan(&rows)",
            "}",
        ];
        assert_eq!(read(&source), ["6 GORM: Scan matches read", "9 GORM: UpdateColumn Club write", "10 GORM: Create - write"]);
    }

    #[test]
    fn a_builder_names_its_table() {
        let source = [
            "import \"xorm.io/builder\"",
            "var a = builder.Select(\"max(id)\").",
            "\tFrom(\"`club` c\")",
            "var b = builder.Delete(builder.Eq{\"a\": \")\"}).Where(c).From(\"player\")",
            "var c = builder.Insert(d).Into(name)",
        ];
        assert_eq!(read(&source), ["2 xorm builder: Select club read", "4 xorm builder: Delete player write"]);
    }
}
