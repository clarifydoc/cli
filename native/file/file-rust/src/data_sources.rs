//! Statements, requests, messages and variables of the environment (`src/extractors/plugins/rust/data-sources.ts`).

use std::borrow::Cow;
use std::cell::LazyCell;

use file_program::{sql_strings, DataSource, Forms};
use js_regex::{column, js_regex, Match};
use model::{trim_end, trim_start};

use crate::client_urls::{of_format, of_helper, of_variable, Address};
use crate::diesel_tables::{line_above, written_by, Tables};
use crate::raw_strings::on_their_lines;
use crate::request_wrappers;
use crate::rust_code::RustCode;

/// The places where a file reads and writes data: its statements, the requests whose method is an argument, and then line by
/// line what a line has first of a table, a request, a variable of the environment and a message.
///
// port: src/extractors/plugins/rust/data-sources.ts#extractRustDataSources@be1139823141
pub fn sources<'t>(forms: &'t Forms<'t>) -> Vec<DataSource<'t>> {
    let mut all: Vec<DataSource<'t>> = sql_strings::sources(on_their_lines(forms.text).split('\n'));
    let tables = Tables::of(forms.text);
    // The functions of a file that makes a request.
    let code = LazyCell::new(|| js_regex!(r"client|reqwest|ureq|surf", "i").test(forms.text).then(|| RustCode::of(forms)));
    if let Some(code) = &*code {
        all.extend(request_wrappers::client_requests(code));
    }
    // The tables that the statement around a line was told to read or write.
    let mut told: Vec<Cow<'t, str>> = Vec::new();
    let mut in_use = false;
    for (row, line) in forms.raw.iter().enumerate() {
        let text = line.text;
        if trim_start(text).starts_with("//") {
            continue;
        }
        if row > 0 && trim_end(forms.raw[row - 1].text).ends_with([';', '{', '}']) {
            told.clear();
        }
        let declares = in_use || js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:use|fn|struct|mod)\b").test(text);
        in_use = (in_use || js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?use\b").test(text)) && !text.contains(';');
        let line = row as u32 + 1;
        let of_table = |table: Cow<'t, str>, write: Option<&str>| DataSource {
            kind: "database",
            name: write.map_or(Cow::Borrowed("diesel"), |write| Cow::Owned(["diesel: ", write].concat())),
            target: Some(table.clone()),
            entity: Some(table),
            access: Some(if write.is_some() { "write" } else { "read" }),
            line,
            ..DataSource::default()
        };
        if let Some((table, at)) = tables.on(text, declares) {
            told.push(table.clone());
            all.push(of_table(table, written_by(forms, row, at)));
            continue;
        }
        // The table of `clubs_of(id).filter(club::league_id.eq(id))` is known by its column, once in a statement.
        let of_column = if declares { None } else { tables.of_column(text) };
        if let Some(table) = of_column.filter(|table| !told.contains(table)) {
            told.push(table.clone());
            all.push(of_table(table, None));
            continue;
        }
        if let Some((call, is_chained)) = client_call(forms, row) {
            let is_param = |name: &str| {
                let at = forms.start_of(row) + (text.len() - trim_start(text).len());
                code.as_ref().and_then(|code| code.function_at(at)).is_some_and(|function| function.param(name).is_some())
            };
            let begins = if is_chained { text.len() - trim_start(text).len() } else { call.start() };
            all.push(DataSource {
                kind: "api-call",
                name: Cow::Owned(call.get(1).unwrap_or_default().to_ascii_uppercase()),
                target: address(forms, row, &call, is_param),
                line,
                column: Some(column(text, begins) as u32),
                ..DataSource::default()
            });
            continue;
        }
        all.extend(variable_or_message(text).map(|(kind, name, target)| DataSource {
            kind,
            name: name.into(),
            target: target.map(Cow::Borrowed),
            line,
            ..DataSource::default()
        }));
    }
    all
}

/// The call of a client in a line, with its method and the text that it is given: `client.get("/clubs")`, `reqwest::get(url)`,
/// `context.client().get(url)`. True: a chain whose client ends the line above.
///
// port: src/extractors/plugins/rust/data-sources.ts#REQWEST_RE@bc313fa58f6a
// port: src/extractors/plugins/rust/data-sources.ts#chainedClientCall@c49c84f85f5f
fn client_call<'t>(forms: &Forms<'t>, row: usize) -> Option<(Match<'t>, bool)> {
    let text = forms.raw[row].text;
    let direct = js_regex!(r#"\b(?:\w*client(?:\s*\(\s*\))?|reqwest|ureq|surf)(?:::|\.)\s*(get|post|put|patch|delete|head)\s*\(\s*(?:"([^"]+)")?"#, "i");
    if let Some(call) = direct.exec(text, 0) {
        return Some((call, false));
    }
    let call = js_regex!(r#"^\s*\.\s*(get|post|put|patch|delete|head)\s*\(\s*(?:"([^"]+)")?"#).exec(text, 0)?;
    let above = forms.raw[line_above(forms, row)?].text;
    js_regex!(r"\b\w*client(?:\s*\(\s*\))?\s*$", "i").test(above).then_some((call, true))
}

/// The address that a call is given. A parameter of the function around it is a hole that the callers fill.
fn address<'t>(forms: &Forms<'t>, row: usize, call: &Match<'t>, is_param: impl Fn(&str) -> bool) -> Option<Cow<'t, str>> {
    if let Some(text) = call.get(2) {
        return Some(Cow::Borrowed(text));
    }
    let text = forms.raw[row].text;
    let told = match of_helper(forms.text, text, call.start()) {
        Address::Other => of_format(forms, row, call.start()),
        told => told,
    };
    match told {
        Address::Is(address) => Some(Cow::Owned(address)),
        Address::Unknown => None,
        Address::Other => {
            let name = js_regex!(r"\(\s*&?([a-z_]\w*)\s*[),]").first_group(&text[call.start()..])?;
            of_variable(forms, row, name, false).or_else(|| is_param(name).then(|| Cow::Owned(["${", name, "}"].concat())))
        }
    }
}

/// The kind, the name and the target of a variable of the environment, or of a message of AMQP.
///
// port: src/extractors/plugins/rust/data-sources.ts#ENV_RE@bca08609ca83
// port: src/extractors/plugins/rust/data-sources.ts#AMQP_PUB_RE@b801b9e74d1d
// port: src/extractors/plugins/rust/data-sources.ts#AMQP_CON_RE@59522b66d690
fn variable_or_message<'t>(text: &'t str) -> Option<(&'static str, &'static str, Option<&'t str>)> {
    if let Some(name) = js_regex!(r#"\benv::var(?:_os)?\s*\(\s*"([^"]+)""#).first_group(text) {
        return Some(("env", "env::var", Some(name)));
    }
    let target = |found: Match<'t>| found.get(1).filter(|target| !target.is_empty());
    if let Some(call) = js_regex!(r#"\.\s*basic_publish\s*\(\s*(?:"([^"]*)")?"#).exec(text, 0) {
        return Some(("queue-publish", "AMQP: basic_publish", target(call)));
    }
    let call = js_regex!(r#"\.\s*basic_consume\s*\(\s*(?:"([^"]*)")?"#).exec(text, 0)?;
    Some(("queue-consume", "AMQP: basic_consume", target(call)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    /// What a text reads and writes, one row in a line.
    fn told(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let one = |of: &DataSource| format!("{} {} {} {} {:?}", of.line, of.name, of.target.as_deref().unwrap_or("-"), of.access.unwrap_or("-"), of.column);
            sources(forms).iter().map(one).collect()
        })
    }

    #[test]
    fn a_line_has_one_source() {
        let text = r##"use schema::club::dsl::*;
use crate::schema::{player, car};
fn wash() {
    // club.load(conn)
    diesel::insert_into(club).values(client.get("/a"));
    players(id)
        .filter(player::id.eq(1))
        .select(player::name)
        .filter(car::id.eq(env::var("A")));
    player::name.eq(env::var_os( "B"));
    player::id.eq(2) }
    let a = sql(r#"SELECT id
        FROM shirts"#);
    channel.basic_publish("cup", "goal"); channel . basic_consume("cup");
    channel.basic_publish("", "goal");
    channel.basic_consume(queue);
}
use a::{
    b, club,
    client };
"##;
        assert_eq!(
            told(text),
            [
                "12 SELECT shirts read None",
                "5 diesel: insert_into club write None",
                "7 diesel player read None",
                "9 diesel car read None",
                "10 diesel player read None",
                "11 diesel player read None",
                "14 AMQP: basic_publish cup - None",
                "15 AMQP: basic_publish - - None",
                "16 AMQP: basic_consume - - None"
            ]
        );
        assert_eq!(told("    env::var(\"A\"); env::var(\"B\")\n    env::var(NAME)"), ["1 env::var A - None"]);
    }

    #[test]
    fn a_client_is_given_an_address() {
        let text = r#"fn load(url: &str, id: u8) {
    /* 🏆 */ my_client.get("/clubs"); reqwest::post(url)
    let far = "/far";
    context.client().Delete(far, 1);
    client

        .put( &url)
    kit
        .put(url)
    surf::head(other);
    client.request(Method::GET, url);
    ureq::get(format!("/clubs/{}", id));
    client.get(format!("{}", id)); client.patch(club_url(id));
}
"#;
        assert_eq!(
            told(text),
            [
                "11 GET ${url} - Some(10)",
                "2 GET /clubs - Some(13)",
                "4 DELETE /far - Some(12)",
                "7 PUT ${url} - Some(8)",
                "10 HEAD - - Some(4)",
                "12 GET /clubs/${id} - Some(4)",
                "13 GET - - Some(4)"
            ]
        );
    }
}
