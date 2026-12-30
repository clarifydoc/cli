//! The data a script reads and writes: requests of `curl` and the like, and the SQL that a client of a database is given.

use file_core::queries::{accesses, opens_statement};
use file_core::DataSource;
use file_tree::Node;
use js_regex::js_regex;
use model::{trim, trim_end};

use crate::commands::{operand_text, operands};
use crate::kinds::Kinds;

/// The programs whose operands, or the text handed to them, are SQL.
// port: src/extractors/plugins/bash/data-sources.ts#DB_CLIENTS@587aa4b9eae8
const DATABASE_CLIENTS: [&str; 10] = ["psql", "mysql", "mariadb", "sqlite3", "sqlcmd", "clickhouse-client", "duckdb", "cockroach", "bq", "snowsql"];

/// The sources, each with the place of its node in the tree.
#[derive(Default)]
pub struct Sources<'t> {
    found: Vec<(usize, DataSource<'t>)>,
    /// The commands that hand something to a client of a database, by their places.
    clients: Vec<usize>,
    texts: Vec<Node<'t>>,
    redirected: Vec<Node<'t>>,
}

impl<'t> Sources<'t> {
    /// `program` is what the command runs, `place` its line and its column.
    // port: src/extractors/plugins/bash/data-sources.ts#BashDataSourceExtractor.visitNode@6afd192a8356
    // port: src/extractors/plugins/bash/data-sources.ts#isDbCommand@e01fce0fdef0
    pub fn command(&mut self, node: Node<'t>, program: Option<&'t str>, (line, column): (u32, u32), kinds: &Kinds) {
        let client = program.filter(|program| matches!(*program, "curl" | "wget" | "http" | "https"));
        if let Some(request) = client.and_then(|client| request(node, client, kinds)) {
            self.found.push((node.index(), DataSource { line, column: Some(column), ..request }));
        }
        // `docker exec db psql -c "…"` runs one too.
        let is_client = program.is_some_and(|program| DATABASE_CLIENTS.contains(&program))
            || operands(node, kinds).any(|operand| operand.kind() == kinds.word && DATABASE_CLIENTS.contains(&operand.text()));
        if is_client {
            self.clients.push(node.index());
            for operand in operands(node, kinds).filter(|operand| [kinds.string, kinds.raw_string, kinds.word].contains(&operand.kind())) {
                self.statements(node.index(), operand_text(operand, kinds), operand.row());
            }
        }
    }

    /// A text that stands in the script and is handed to a command.
    pub fn text(&mut self, node: Node<'t>) {
        self.texts.push(node);
    }

    /// A command to which something is handed.
    pub fn redirected(&mut self, node: Node<'t>) {
        self.redirected.push(node);
    }

    /// The sources in the order of the text: those of a text before those of the commands that it is handed to.
    pub fn finish(mut self) -> Vec<DataSource<'t>> {
        for node in std::mem::take(&mut self.redirected) {
            let (from, end) = (node.index(), node.end_index());
            let text = self.texts.get(self.texts.partition_point(|text| text.index() < from)).filter(|text| text.index() < end).copied();
            let client = self.clients.get(self.clients.partition_point(|client| *client < from)).filter(|client| **client < end);
            if let (Some(text), Some(_)) = (text, client) {
                self.statements(from, text.text(), text.row());
            }
        }
        self.found.sort_by_key(|(at, _)| *at);
        self.found.into_iter().map(|(_, source)| source).collect()
    }

    /// The tables of each statement in a text that begins in this row, each with the line its statement begins in. A
    /// statement ends with a line that ends in `;`.
    // port: src/extractors/plugins/bash/data-sources.ts#sqlSources@e141ed0880c6
    // port: src/extractors/plugins/bash/data-sources.ts#literal@e198beffed17
    fn statements(&mut self, at: usize, text: &str, row: usize) {
        if !js_regex!(r"\b(?:SELECT|INSERT|UPDATE|DELETE|MERGE|REPLACE|TRUNCATE|CREATE|DROP|ALTER)\b", "i").test(text) {
            return;
        }
        let mut statement = String::new();
        let mut begin = row;
        let mut read = |statement: &str, begin: usize| {
            let statement = trim(statement);
            if opens_statement(statement) {
                self.found.extend(accesses(statement).into_iter().map(|access| (at, access.record(begin as u32 + 1))));
            }
        };
        for (n, line) in text.split('\n').enumerate() {
            if trim(&statement).is_empty() {
                statement.clear();
                begin = row + n;
            }
            statement.push(' ');
            // It is read as the text of a program, where these two are escaped.
            line.split_inclusive(['\\', '"']).for_each(|part| match part.strip_suffix(['\\', '"']) {
                Some(before) => statement.extend([before, "\\", &part[before.len()..]]),
                None => statement.push_str(part),
            });
            if trim_end(line).ends_with(';') {
                read(&statement, begin);
                statement.clear();
            }
        }
        read(&statement, begin);
    }
}

/// The flags of these programs that take the next word for their value.
// port: src/extractors/plugins/bash/data-sources.ts#VALUE_FLAGS@1b16282b7600
#[rustfmt::skip]
const VALUE_FLAGS: [&str; 41] = [
    "-o", "--output", "--output-document", "-H", "--header", "-u", "--user", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie",
    "-c", "--cookie-jar", "-w", "--write-out", "-T", "--upload-file", "--cacert", "--cert", "-E", "--key", "-x", "--proxy", "-m",
    "--max-time", "--connect-timeout", "--retry", "--retry-delay", "-r", "--range", "-K", "--config", "--resolve", "-P",
    "--directory-prefix", "--header-file", "--auth", "--output-file", "--timeout",
];

/// The request that a command sends, without its place.
// port: src/extractors/plugins/bash/data-sources.ts#httpCall@40b8b00a2a42
fn request<'t>(node: Node<'t>, client: &str, kinds: &Kinds) -> Option<DataSource<'t>> {
    let mut method: Option<String> = None;
    let mut url: Option<&'t str> = None;
    let mut has_body = false;
    let mut words = operands(node, kinds).map(|operand| operand_text(operand, kinds));
    while let Some(word) = words.next() {
        let named = |method: &str| Some(method.to_uppercase()).filter(|method| !method.is_empty());
        if let Some(flag) = js_regex!(r"^(?:-X|--request)(?:=?(\w+))?$").exec(word, 0) {
            method = named(flag.get(1).or_else(|| words.next()).unwrap_or(""));
        } else if let Some(of) = word.strip_prefix("--method=") {
            // An empty one is still said.
            method = Some(of.to_uppercase());
        } else if js_regex!(r"^(?:-d|--data(?:-raw|-binary|-urlencode)?|-F|--form|--json|--post-data|--post-file)(?:=|$)").test(word) {
            has_body = true;
            if !word.contains('=') {
                words.next();
            }
        } else if matches!(word, "-I" | "--head") {
            method = Some("HEAD".to_string());
        } else if client.starts_with("http") && matches!(word, "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS") {
            method = Some(word.to_string());
        } else if VALUE_FLAGS.contains(&word) || client == "wget" && matches!(word, "-O" | "-a") {
            words.next();
        } else if !word.starts_with('-') && url.is_none() && js_regex!(r"^(?:https?:\/\/|\$\{?\w+|\/)").test(word) {
            url = Some(word);
        }
    }
    let url = url?;
    let base = js_regex!(r"^\$\{?(\w+)(?::-[^}]*)?\}?(?=\/)").exec(url, 0);
    let target = js_regex!(r"\$\{?(\w+)\}?", "g").replace(base.as_ref().map_or(url, |base| &url[base.end()..]), "{$1}");
    if !target.starts_with('/') && !js_regex!(r"^https?:\/\/").test(&*target) {
        return None;
    }
    let verb = method.as_deref().unwrap_or(if has_body { "POST" } else { "GET" });
    Some(DataSource {
        kind: "api-call",
        name: format!("{verb} {target}").into(),
        target: target.into(),
        base_env: base.and_then(|base| base.get(1)).filter(|variable| js_regex!(r"^[A-Z][A-Z0-9_]*$").test(*variable)),
        ..DataSource::default()
    })
}
