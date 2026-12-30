//! Which names of a file hold data: such a one is given to what makes a handler, and is no handler.

use std::rc::Rc;

use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{is_space, trim, trim_start};

use super::arguments::arguments_at;
use crate::text::Text;

/// The names that some lines declare as variables with data, and those of the receivers there.
#[derive(Default)]
struct Declared<'t> {
    values: Vec<&'t str>,
    receivers: Vec<&'t str>,
}

/// The same, to ask for a name.
struct Scope<'t> {
    values: LookupSet<&'t str>,
    receivers: LookupSet<&'t str>,
}

/// The variables of a file, asked for by the line where a name is used: a function has its own ones.
pub struct Values<'t, 'f> {
    text: &'f Text<'t>,
    /// The lines that begin a function.
    functions: Vec<usize>,
    names: LookupSet<&'t str>,
    package: Declared<'t>,
    /// By the line of the function. The one of the package itself is behind the last line.
    scopes: LookupMap<usize, Rc<Scope<'t>>>,
    /// The fields of its types and the methods.
    members: Option<(LookupSet<&'t str>, LookupSet<&'t str>)>,
}

impl<'t, 'f> Values<'t, 'f> {
    pub fn new(text: &'f Text<'t>) -> Self {
        let lines = || (0..text.count()).map(|row| text.served.row(row));
        let functions = lines().enumerate().filter(|(_, line)| js_regex!(r"^func\b").test(*line)).map(|(row, _)| row).collect();
        let mut names = LookupSet::new();
        lines().filter_map(function_name).for_each(|name| {
            names.insert(name);
        });
        let package = declared(lines().filter(|line| line.strip_prefix("var").is_some_and(|rest| rest.starts_with(is_space))));
        Values { text, functions, names, package, scopes: LookupMap::new(), members: None }
    }

    fn scope(&mut self, row: usize) -> Rc<Scope<'t>> {
        let behind = self.functions.partition_point(|start| *start <= row);
        let start = behind.checked_sub(1).map(|at| self.functions[at]);
        let key = start.unwrap_or(self.text.count());
        if let Some(scope) = self.scopes.get(&key) {
            return scope.clone();
        }
        let own = start.map_or_else(Declared::default, |start| {
            let end = self.functions.get(behind).copied().unwrap_or(self.text.count());
            declared((start..end).map(|row| self.text.served.row(row)))
        });
        let mut scope = Scope { values: LookupSet::new(), receivers: LookupSet::new() };
        for name in self.package.values.iter().chain(&own.values) {
            // A function of the file is no value in a function.
            if start.is_none() || !self.names.contains(name) {
                scope.values.insert(*name);
            }
        }
        for name in own.receivers {
            scope.receivers.insert(name);
        }
        let scope = Rc::new(scope);
        self.scopes.insert(key, scope.clone());
        scope
    }

    /// Whether a name that is used on a line holds data: a variable, or a field of one that is no method.
    pub fn is_value(&mut self, name: &str, row: usize) -> bool {
        let scope = self.scope(row);
        if scope.values.contains(name) {
            return true;
        }
        let Some((of, member)) = name.split_once('.').filter(|(of, member)| is_name(of) && is_name(member)) else { return false };
        if !scope.values.contains(of) && !scope.receivers.contains(of) {
            return false;
        }
        let text = self.text;
        let (fields, methods) = self.members.get_or_insert_with(|| (fields(text), methods(text)));
        fields.contains(member) && !methods.contains(member)
    }
}

fn is_name(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_]\w*$").test(text)
}

fn function_name(line: &str) -> Option<&str> {
    js_regex!(r"^func\s*(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*[[(]").first_group(line)
}

/// Whether a type says that it holds a function, which can be a handler.
///
// port: src/extractors/plugins/go/routes.ts#FUNC_TYPE_RE@f58d48cddf57
fn holds_function(of: &str) -> bool {
    js_regex!(r"Handler|^func\b|Middleware|Func\b").test(of)
}

// port: src/extractors/plugins/go/routes.ts#declaredValues@06df3a1314ef
fn declared<'t>(lines: impl Iterator<Item = &'t str>) -> Declared<'t> {
    let mut found = Declared::default();
    let mut others = LookupSet::new();
    let mut take = |name: &'t str, is_value: bool| {
        if is_value {
            found.values.push(name);
        } else {
            others.insert(name);
        }
    };
    for line in lines {
        if let Some(name) = function_name(line) {
            take(name, false);
            let is_method = js_regex!(r"^func\s*\(").test(line);
            if let Some(receiver) = js_regex!(r"^func\s*\(\s*([A-Za-z_]\w*)\s+\*?[A-Za-z_]").first_group(line) {
                found.receivers.push(receiver);
            }
            let from = if is_method { line.find(')').map_or(0, |at| at + 1) } else { 0 };
            let Some(open) = line[from..].find('(') else { continue };
            let params = arguments_at(line, from + open).list;
            let typed = params.iter().any(|param| param.contains(is_space));
            for param in params {
                match param.split_once(is_space) {
                    Some((name, of)) => take(name, !holds_function(trim_start(of))),
                    // It has the type of the one behind it.
                    None if typed && is_name(param) => take(param, true),
                    None => {}
                }
            }
            continue;
        }
        if let Some(variable) = js_regex!(r"^\s*var\s+([A-Za-z_]\w*)\s+(\S.*?)(?:\s*=.*)?$").exec(line, 0) {
            if let (Some(name), Some(of)) = (variable.get(1), variable.get(2)) {
                take(name, !holds_function(of));
            }
        }
        if !line.contains(":=") {
            continue;
        }
        if let Some(names) = js_regex!(r"^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=\s*(.*)$").exec(line, 0) {
            // A function, another name, and what makes a handler.
            let given = names.get(2).map_or("", trim);
            let is_value = !js_regex!(r"^(?:func\b|&?[\w.]+\s*$|[\w.]*(?:[Hh]andler|Func)\w*\s*\()").test(given);
            names.get(1).unwrap_or_default().split(',').for_each(|name| take(trim(name), is_value));
        }
    }
    found.values.retain(|name| !others.contains(name));
    found
}

/// The fields of the types that are written over several lines. One that holds a function is left out.
///
// port: src/extractors/plugins/go/routes.ts#structFieldNames@bc518a74c4ef
fn fields<'t>(text: &Text<'t>) -> LookupSet<&'t str> {
    let mut all = LookupSet::new();
    let (mut in_type, mut depth) = (false, 0i32);
    for row in 0..text.count() {
        let line = text.served.row(row);
        if !in_type {
            in_type = js_regex!(r"^\s*type\s+\w+(?:\[[^\]]*\])?\s+struct\s*\{\s*$").test(line);
            continue;
        }
        if depth == 0 {
            if trim_start(line).starts_with('}') {
                in_type = false;
                continue;
            }
            if let Some(field) = js_regex!(r"^\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(\S.*)$").exec(line, 0) {
                if field.get(2).is_some_and(|of| js_regex!(r"^[*[\w(]").test(of) && !holds_function(of)) {
                    for name in field.get(1).unwrap_or_default().split(',') {
                        all.insert(trim(name));
                    }
                }
            }
        }
        for byte in line.bytes() {
            depth += i32::from(byte == b'{') - i32::from(byte == b'}');
        }
    }
    all
}

// port: src/extractors/plugins/go/routes.ts#methodNames@591cae16b31a
fn methods<'t>(text: &Text<'t>) -> LookupSet<&'t str> {
    let mut all = LookupSet::new();
    for row in 0..text.count() {
        if let Some(name) = js_regex!(r"^func\s*\([^)]*\)\s*([A-Za-z_]\w*)\s*[[(]").first_group(text.served.row(row)) {
            all.insert(name);
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn values(text: &str, row: usize, names: &[&'static str]) -> Vec<&'static str> {
        with_text(text, |text| {
            let mut values = Values::new(text);
            names.iter().copied().filter(|name| values.is_value(name, row)).collect()
        })
    }

    #[test]
    fn a_function_has_its_own_values() {
        let text = "var db *sql.DB\nvar show http.HandlerFunc\nfunc A(a, b int, h gin.HandlerFunc, c string) {\n\td, e := open()\n\tf := show\n\tg := newHandler(a)\n}\nfunc B() {\n}";
        assert_eq!(values(text, 3, &["db", "show", "a", "b", "h", "c", "d", "e", "f", "g", "A"]), ["db", "a", "b", "c", "d", "e"]);
        assert_eq!(values(text, 8, &["db", "a"]), ["db"]);
        assert_eq!(values(text, 0, &["db", "a"]), ["db"]);
    }

    #[test]
    fn a_field_of_a_value_is_one() {
        let text = "type Server struct {\n\tdb, kit *sql.DB\n\tshow http.HandlerFunc\n\tinner struct {\n\t\tx int\n\t}\n}\nfunc (s *Server) Ping(c Ctx) {\n}\nfunc (s *Server) kit() {\n}";
        assert_eq!(values(text, 8, &["s.db", "s.kit", "s.show", "s.x", "s.Ping", "c.db", "d.db", "s", "s.db.x"]), ["s.db", "c.db"]);
        assert_eq!(values(text, 10, &["s.db", "c.db"]), ["s.db"]);
    }
}
