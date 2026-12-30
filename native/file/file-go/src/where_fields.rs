//! The fields that a statement filters on, and where their values come from.

use file_program::{DataSource, Origin, WhereField, WhereObject};
use js_regex::{dynamic, js_regex, Match};
use model::{trim, trim_end};

use crate::conditions::{compared, condition, pairs_of, Pair};
use crate::functions::GoFunction;
use crate::scope::{close_at, is_name, split_args, string_literal, Scope};
use crate::text::Text;
use crate::xorm::{opened, without_comment};

/// Gives the statements among the sources of a file what they filter on, where the value has a known origin.
///
// port: src/extractors/plugins/go/arg-origins.ts#addGoWhereFields@99bafdca3cfb
pub fn add<'t>(text: &Text<'t>, functions: &[GoFunction<'t>], sources: &mut [DataSource<'t>]) {
    let mut last: Option<Scope> = None;
    for source in sources.iter_mut().filter(|source| source.kind == "database") {
        let is_xorm = source.name.starts_with("xorm");
        if !js_regex!(r"^(?:xorm|GORM)\b").test(&*source.name) {
            continue;
        }
        let row = source.line as usize - 1;
        let Some(function) = functions.iter().find(|function| function.start <= row && row <= function.end) else { continue };
        let scope = match last.take() {
            Some(scope) if scope.function.start == function.start => last.insert(scope),
            _ => last.insert(Scope::new(text, function)),
        };
        let verb = js_regex!(r"^[^:]*:\s*").exec(&*source.name, 0).map_or(&*source.name, |label| &source.name[label.end()..]);
        let statement = Statement { text: statement_at(text, row, function), verb, scope, row, is_xorm };
        let mut fields: Vec<WhereField> = Vec::new();
        for Pair { field, value, owner } in statement.pairs() {
            if fields.iter().any(|known| known.field == field) {
                continue;
            }
            if let Some((origin, transform)) = scope.origin(value, row).filter(|(origin, _)| !matches!(origin.kind, "literal" | "receiver")) {
                fields.push(WhereField { field, origin, transform, field_of: owner.map(Into::into) });
            }
        }
        let objects = statement.objects();
        source.where_fields = fields;
        source.where_objects = objects;
    }
}

/// The lines of the statement that a line belongs to: up to where its chain begins, and down to where it ends.
///
// port: src/extractors/plugins/go/arg-origins.ts#statementAt@a3f1eb02875a
fn statement_at<'t>(text: &Text<'t>, row: usize, function: &GoFunction) -> &'t str {
    let lines = |from: usize, to: usize| text.cut(from, to + 1).0;
    let goes_on = |text: &str| trim_end(text).ends_with('.');
    let mut from = row;
    while from > function.start + 1 && row - from < 40 && (goes_on(without_comment(text, from - 1)) || opened(lines(from, row)) < 0) {
        from -= 1;
    }
    let mut to = row;
    while to < function.end && to - row < 20 && (goes_on(lines(from, to)) || opened(lines(from, to)) > 0) {
        to += 1;
    }
    lines(from, to)
}

struct Statement<'s, 'a, 't> {
    text: &'t str,
    /// The call that ends it.
    verb: &'s str,
    scope: &'s Scope<'a, 't>,
    row: usize,
    is_xorm: bool,
}

// port: src/extractors/plugins/go/arg-origins.ts#filtersOf@6ad90826b50e
impl<'t> Statement<'_, '_, 't> {
    /// What the bracket holds that a match ends with.
    fn held(&self, found: &Match) -> Option<&'t str> {
        let open = found.end() - 1;
        close_at(self.text, open).map(|close| &self.text[open + 1..close])
    }

    fn conditions(&self) -> impl Iterator<Item = Vec<&'t str>> + '_ {
        let calls = js_regex!(r"\.\s*(?:Where|And|Or|Not|Having)\s*\(", "g").match_all(self.text);
        calls.filter_map(|call| self.held(&call)).map(split_args)
    }

    /// The arguments of the calls that end it.
    fn ends(&self) -> impl Iterator<Item = Vec<&'t str>> + '_ {
        let verb = dynamic(&[r"\b", self.verb, r"\s*(?:\[[^\]]*\]\s*)?\("].concat(), "g").expect("a name is a pattern");
        let calls: Vec<_> = verb.match_all(self.text).collect();
        calls.into_iter().filter_map(|call| self.held(&call)).map(split_args)
    }

    /// The columns and fields that it compares, each with its value.
    fn pairs(&self) -> Vec<Pair<'t>> {
        let mut all = Vec::new();
        let of = |field: &'t str, value| Pair { field: field.into(), value, owner: None };
        for arguments in self.conditions() {
            match arguments.first().copied().and_then(string_literal) {
                Some(text) => {
                    let compared = compared(text).into_iter().zip(&arguments[1..]).filter(|(_, value)| !value.is_empty());
                    all.extend(compared.map(|(field, value)| Pair { field, value, owner: None }));
                }
                None if arguments.len() == 1 => all.extend(condition(arguments[0], self.scope, self.row).unwrap_or_default()),
                None => {}
            }
        }
        for call in js_regex!(r"\.\s*ID\s*\(\s*([^()]+?)\s*\)", "g").match_all(self.text) {
            all.extend(call.get(1).map(|value| of("id", value)));
        }
        for call in js_regex!(r#"\.\s*In\s*\(\s*"([\w.`]+)"\s*,\s*([^()]+?)\s*\)"#, "g").match_all(self.text) {
            let pair = call.get(1).zip(call.get(2));
            all.extend(pair.map(|(field, value)| Pair { field: field.replace('`', "").into(), value, owner: None }));
        }
        for map in js_regex!(r"\bbuilder\.Eq\s*\{", "g").match_all(self.text) {
            all.extend(self.held(&map).map(|body| pairs_of(body, true, None)).unwrap_or_default());
        }
        // GORM finds by the key that stands behind what it fills: `First(&club, id)`.
        if !self.is_xorm && matches!(self.verb, "First" | "Take" | "Last" | "Find") {
            for arguments in self.ends() {
                if let [filled, key] = arguments[..] {
                    if filled.starts_with('&') && string_literal(key).is_none() {
                        all.push(of("id", key));
                    }
                }
            }
        }
        // The fields of a struct that is a condition have the names that its type gives them.
        let first = js_regex!(r"\.\s*(?:Get|Exist|Where|Find|First|Delete|Count)\s*\(\s*&([A-Za-z_][\w.]*)\s*\{", "g");
        let second = js_regex!(r"\.\s*(?:Find|FindAndCount|Iterate)\s*\(\s*[^,(){}]+,\s*&([A-Za-z_][\w.]*)\s*\{", "g");
        for literal in first.match_all(self.text).chain(second.match_all(self.text)) {
            all.extend(self.held(&literal).map(|body| pairs_of(body, false, literal.get(1))).unwrap_or_default());
        }
        all
    }

    /// The objects that it filters on with all that they hold. Only xorm does so.
    fn objects(&self) -> Vec<WhereObject<'t>> {
        let mut all: Vec<WhereObject> = Vec::new();
        if !self.is_xorm {
            return all;
        }
        for arguments in self.conditions() {
            if let [given] = arguments[..] {
                if self.scope.param(given).is_some() && condition(given, self.scope, self.row).is_none() {
                    all.extend(self.object(given));
                }
            }
        }
        // The struct that a read or a delete is given is a condition with the fields that it has set.
        let place = match self.verb {
            "Get" | "Exist" | "Count" | "Delete" => 0,
            "Find" | "FindAndCount" | "Iterate" => 1,
            _ => return all,
        };
        if js_regex!(r"\bNoAutoCondition\s*\(").test(self.text) {
            return all;
        }
        for arguments in self.ends() {
            if let Some(object) = arguments.get(place).and_then(|given| self.object(given)) {
                if !all.iter().any(|known| known.origin == object.origin) {
                    all.push(object);
                }
            }
        }
        all
    }

    /// The object that an argument is: a parameter or the receiver, or a copy of one.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#objectOrigin@0ace3f65b5e1
    fn object(&self, argument: &'t str) -> Option<WhereObject<'t>> {
        let name = trim(argument);
        let name = name.strip_prefix('&').unwrap_or(name);
        if !is_name(name) {
            return None;
        }
        let origin_of = |name: &'t str| {
            if Some(name) == self.scope.receiver {
                return Some(Origin { kind: "receiver", ..Origin::default() });
            }
            let index = self.scope.param(name)? as u32;
            Some(Origin { kind: "param", name: Some(name.into()), index: Some(index), ..Origin::default() })
        };
        let mut except = Vec::new();
        let (base, origin) = match origin_of(name) {
            Some(origin) => (name, origin),
            None => {
                let base = self.scope.copied(name)?;
                except = self.scope.written_fields(name, self.row);
                (base, origin_of(base)?)
            }
        };
        if self.scope.writes(base, None, Some(self.row)) {
            return None;
        }
        except.extend(self.scope.written_fields(base, self.row));
        except.sort_unstable();
        except.dedup();
        Some(WhereObject { origin, except: except.into_iter().map(Into::into).collect() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions::functions;
    use crate::testkit::with_text;

    /// What the statement on the line that ends with `// here` filters on, which `name` makes.
    fn read(name: &'static str, lines: &[&str]) -> String {
        with_text(&lines.join("\n"), |text| {
            let row = (0..text.count()).find(|row| text.raw(*row).ends_with("// here")).unwrap();
            let mut sources = [DataSource { kind: "database", name: name.into(), line: row as u32 + 1, ..DataSource::default() }];
            add(text, &functions(text.forms), &mut sources);
            let of = |origin: &Origin| [origin.name.as_deref().unwrap_or(origin.kind), origin.member.as_deref().unwrap_or_default()].join(".");
            let fields =
                sources[0].where_fields.iter().map(|field| format!("{}{}={}", field.field, field.field_of.as_deref().unwrap_or_default(), of(&field.origin)));
            let objects = sources[0].where_objects.iter().map(|object| format!("{}-{}", of(&object.origin), object.except.join("-")));
            fields.chain(objects).collect::<Vec<_>>().join(" ")
        })
    }

    #[test]
    fn a_statement_compares_columns_with_values() {
        let source = [
            "func (l *League) find(ctx context.Context, id int, name string, cond builder.Cond) {",
            "\tdb.GetEngine(ctx).",
            "\t\tWhere(\"league_id = ? AND `name` = ? AND a = ?\", id, name, 1).",
            "\t\tAnd(builder.Eq{\"garage\": l.Garage}).In(\"car\", name).",
            "\t\tAnd(cond).Cols(",
            "\t\t\"a\",",
            "\t).ID(id).Find(&all) // here",
            "}",
        ];
        assert_eq!(read("xorm: Find", &source), "league_id=id. name=name. garage=Garage. id=id. car=name. cond.-");
    }

    #[test]
    fn a_struct_is_a_condition() {
        let source = |last: &'static str| ["func (l *League) find(club *Club, id int) {", "\tclub.Name = \"a\"", "\tcup := *club", "\tcup.Year++", last, "}"];
        assert_eq!(read("xorm: Get", &source("\tsess.Get(club) // here")), "club.-Name");
        assert_eq!(read("xorm: Get", &source("\tsess.Get(&cup) // here")), "club.-Name-Year");
        assert_eq!(read("xorm: Get", &source("\tsess.NoAutoCondition().Get(club) // here")), "");
        assert_eq!(read("xorm: Find", &source("\tsess.Find(&all, l) // here")), "receiver.-");
        assert_eq!(read("xorm: Find", &source("\tsess.Find(&all, &Player{Club: club.Key}) // here")), "ClubPlayer=club.Key");
        assert_eq!(read("GORM: First", &source("\tdb.First(&all, id) // here")), "id=id.");
        assert_eq!(read("GORM: First", &source("\tdb.First(&Club{ID: id}) // here")), "IDClub=id.");
        assert_eq!(read("SELECT", &source("\tdb.First(&Club{ID: id}) // here")), "");
    }
}
