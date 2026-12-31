//! The statements in SQL that stand in strings, one line after the other. What one of them says is read by
//! `file_core::queries`.

use file_core::queries::{accesses, opens_statement};
use js_regex::js_regex;

use crate::data::DataSource;

/// The texts of the strings of a line with a space between them, and whether there is one. A name of capitals between two
/// strings, or at the head of the line, stands for a text of its own.
///
// port: src/extractors/plugins/shared/sql-string-sources.ts#tokenStream@129f360cb29c
// port: src/extractors/plugins/shared/sql-string-sources.ts#LINE_TOKEN_RE@52fc8a6237e7
// port: src/extractors/plugins/shared/sql-string-sources.ts#HOLE_IN_GAP_RE@b38b480b5f3b
fn texts_of(line: &str) -> (String, bool) {
    let (mut all, mut is_empty, mut has_string) = (String::new(), true, false);
    let mut end = 0;
    // A name of quoted parts is one name: `Quote("league") + "." + Quote("clubs")`. Where a value follows the point that no
    // string says, the name of the league is not joined with what comes after it.
    let mut is_open = false;
    for found in js_regex!(r#""((?:[^"\\]|\\.)*)"|\b([A-Z][A-Z0-9_]{2,})\b"#, "g").match_all(line) {
        let gap = &line[end..found.start()];
        end = found.end();
        let text = match found.get(1) {
            Some(".") if !is_empty => {
                all.push('.');
                has_string = true;
                is_open = true;
                continue;
            }
            Some(text) => {
                has_string = true;
                text
            }
            None if has_string || is_empty => {
                is_open = false;
                found.get(2).unwrap_or_default()
            }
            None => continue,
        };
        // A value between the two: a name that nothing calls.
        let is_joined = is_open && !js_regex!(r"[A-Za-z_][\w.]*(?![\w.]*\s*\()").test(gap);
        if !is_empty && !is_joined {
            all.push(' ');
        }
        all.push_str(text);
        is_empty = false;
        is_open = false;
    }
    (all, has_string)
}

/// Whether the code of a line has a `;`, which ends the statement around it.
///
// port: src/extractors/plugins/shared/sql-string-sources.ts#endsStatement@24bfa3d10c0e
fn ends_statement(line: &str) -> bool {
    line.contains(';') && js_regex!(r#""(?:[^"\\]|\\.)*""#, "g").replace(line, "").contains(';')
}

/// The statements in the strings of these lines, in the order of the lines. One goes on as long as each line has a string.
///
// port: src/extractors/plugins/shared/sql-string-sources.ts#extractSqlStringDataSources@0d284cf2818a
pub fn sources<'l>(lines: impl Iterator<Item = &'l str>) -> Vec<DataSource<'static>> {
    let mut all = Vec::new();
    // The text of a statement and its first line.
    let mut open: Option<(String, u32)> = None;
    let mut end = |open: &mut Option<(String, u32)>| {
        if let Some((text, line)) = open.take() {
            all.extend(accesses(&text).into_iter().map(|access| DataSource::from(access.record(line))));
        }
    };
    for (row, line) in lines.enumerate() {
        if js_regex!(r"^\s*(\/\/|\/\*|\*)").test(line) {
            continue;
        }
        if !line.contains('"') {
            end(&mut open);
            continue;
        }
        let (text, has_string) = texts_of(line);
        match &mut open {
            Some((all, _)) if has_string => {
                all.push('\n');
                all.push_str(&text);
            }
            _ => {
                end(&mut open);
                if !has_string || !opens_statement(&text) {
                    continue;
                }
                open = Some((text, row as u32 + 1));
            }
        }
        if ends_statement(line) {
            end(&mut open);
        }
    }
    end(&mut open);
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(text: &str) -> Vec<String> {
        sources(text.split('\n')).iter().map(|source| format!("{} {} {}", source.line, source.name, source.target.as_deref().unwrap_or("-"))).collect()
    }

    #[test]
    fn the_strings_of_a_line_are_one_text() {
        for (line, text) in [
            (r#"q := "SELECT *" + " FROM clubs""#, "SELECT *  FROM clubs"),
            (r#""from " + CLUB_TABLE + " where""#, "from  CLUB_TABLE  where"),
            (r#"CLUB_TABLE + SEASON + "a" + SEASON"#, "CLUB_TABLE a SEASON"),
            (r#""FROM " + Quote("league") + "." + Quote("clubs")"#, "FROM  league.clubs"),
            (r#""FROM " + Quote("league") + "." + Quote(table) + " WHERE""#, "FROM  league.  WHERE"),
            (r#""" + "" + "a""#, "  a"),
            (r#""." + "a""#, ". a"),
        ] {
            assert_eq!(texts_of(line).0, text, "{line}");
        }
        assert_eq!(texts_of("KICK_OFF \""), ("KICK_OFF".to_string(), false));
    }

    #[test]
    fn a_statement_goes_on_over_lines_with_strings() {
        assert_eq!(
            told("a := \"SELECT name\" +\n\t\" FROM clubs\"\n}\nb := \"UPDATE players SET a = 1\";\n\"FROM cars\""),
            ["1 SELECT clubs", "4 UPDATE players"]
        );
        assert_eq!(told("// \"SELECT a FROM clubs\"\n\"SELECT a\"\n\n\"FROM clubs\""), Vec::<String>::new());
        assert_eq!(told("\"SELECT a FROM clubs WHERE a = ';'\"\n\"JOIN players\""), ["1 SELECT clubs", "1 SELECT players"]);
    }
}
