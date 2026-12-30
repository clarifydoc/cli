//! The clients and the names of an address that a file gives a base: `client.SetBaseURL("http://league-api:8080")`,
//! `Api{baseURL: os.Getenv("LEAGUE_URL")}`.

use std::borrow::Cow;

use file_program::ClientBase;
use js_regex::{built, js_regex, JsRegex, Match};
use lookup::LookupSet;
use model::{trim, trim_end};

use crate::text::Text;

/// What a base is: a text with a host, or a variable of the environment.
///
// port: src/extractors/plugins/go/http-clients.ts#BASE_VALUE@534eaa26d66e
const BASE: &str = r#"(?:"(https?:\/\/[^"\s]+)"|os\.Getenv\(\s*"(\w+)"\s*\))"#;

// port: src/extractors/plugins/go/http-clients.ts#leaf@0390778b94b2
fn leaf(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or_default()
}

/// The client with the base that a match has at a group and the next one.
///
// port: src/extractors/plugins/go/http-clients.ts#refOf@56066329ea51
fn based<'t>(client: &'t str, found: &Match<'t>, group: usize, row: usize) -> Option<ClientBase<'t>> {
    let (kind, key) = match found.get(group) {
        Some(address) => ("literal", address),
        None => ("env", found.get(group + 1)?),
    };
    Some(ClientBase { client: client.into(), scope: "file", kind, key: key.into(), line: row as u32 + 1 })
}

/// The base that a chain of calls from `resty.New()` on gives its client. It may go on over the next lines.
///
// port: src/extractors/plugins/go/http-clients.ts#RESTY_BASE_RE@13f1628efb1a
fn of_chain<'t>(text: &Text<'t>, client: &'t str, row: usize) -> Option<ClientBase<'t>> {
    let base = || built!(JsRegex::new(&[r"\.\s*Set(?:BaseURL|HostURL)\(\s*", BASE, r"\s*\)"].concat(), ""));
    let mut chain = Cow::Borrowed(text.raw(row));
    for next in (row + 1..text.count()).take(6).map(|row| text.raw(row)) {
        if !trim_end(&chain).ends_with('.') && !trim(next).starts_with('.') {
            break;
        }
        chain = [&chain, " ", trim(next)].concat().into();
    }
    match chain {
        Cow::Borrowed(line) => based(client, &base().exec(line, 0)?, 1, row),
        Cow::Owned(chain) => {
            let ClientBase { kind, key, .. } = based("", &base().exec(chain.as_str(), 0)?, 1, row)?;
            Some(ClientBase { client: client.into(), scope: "file", kind, key: key.into_owned().into(), line: row as u32 + 1 })
        }
    }
}

/// The bases that a file states, one of a line.
///
// port: src/extractors/plugins/go/http-clients.ts#extractGoHttpClientRegistrations@2b553b6d0d95
// port: src/extractors/plugins/go/http-clients.ts#RESTY_DECL_RE@72717d55cd59
// port: src/extractors/plugins/go/http-clients.ts#RESTY_SET_RE@7c5f61632d97
// port: src/extractors/plugins/go/http-clients.ts#URL_HOLDER_RE@c4197ee41e7e
pub fn registrations<'t>(text: &Text<'t>) -> Vec<ClientBase<'t>> {
    let of_row = |row: usize| {
        let line = text.raw(row);
        let is_resty = line.contains("resty.New");
        // Each of them has one of these.
        if !is_resty && !line.contains("os.Getenv") && !line.contains("\"http") || js_regex!(r"^\s*\/\/").test(line) {
            return None;
        }
        if is_resty {
            if let Some(client) = js_regex!(r"^\s*(?:var\s+)?((?:\w+\.)*\w+)\s*(?::=|=)\s*resty\.New\w*\(").first_group(line) {
                return of_chain(text, leaf(client), row);
            }
        }
        let set = built!(JsRegex::new(&[r"(?:^\s*|[;{]\s*)((?:\w+\.)*\w+)\.Set(?:BaseURL|HostURL)\(\s*", BASE, r"\s*\)"].concat(), ""));
        if let Some(found) = set.exec(line, 0) {
            return based(leaf(found.get(1)?), &found, 2, row);
        }
        let holder = built!(JsRegex::new(&[r"(?:^|[\s,{(])(?:\w+\.)?(\w*(?:[Bb]ase|URL|Url|Host|Addr|Endpoint)\w*)\s*(?:=|:)(?!=)\s*", BASE].concat(), ""));
        let found = holder.exec(line, 0)?;
        based(found.get(1)?, &found, 2, row)
    };
    (0..text.count()).filter_map(of_row).collect()
}

/// The names that a file gives a base.
///
// port: src/extractors/plugins/go/http-clients.ts#goRegisteredClients@d85fd2398f9b
pub fn registered<'t>(text: &Text<'t>) -> LookupSet<Cow<'t, str>> {
    registrations(text).into_iter().map(|of| of.client).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_client_has_a_base() {
        let told = |source: &str| {
            with_text(source, |text| {
                let tell = |of: &ClientBase| format!("{} {} {} {}", of.line, of.client, of.kind, of.key);
                registrations(text).iter().map(tell).collect::<Vec<_>>()
            })
        };
        let source = [
            r#"a.league = resty.New().SetBaseURL("http://league-api:8080")"#,
            "cup := resty.NewWithClient(c).",
            "\tSetTimeout(9).",
            "\tSetHostURL(os.Getenv(\"CUP_URL\"))",
            r#"if x { s.cup.SetBaseURL("https://cup.example.com/v1") }"#,
            r#"garage := &Garage{BaseURL: "http://garage", x: 1}"#,
            r#"// garageURL = "http://garage""#,
            r#"carURL := "http://cars""#,
            r#"carURL = os.Getenv( "CAR_URL" )"#,
            r#"if carURL == "http://cars" {"#,
            r#"b := resty.New()"#,
        ];
        let expected = [
            "1 league literal http://league-api:8080",
            "2 cup env CUP_URL",
            "5 cup literal https://cup.example.com/v1",
            "6 BaseURL literal http://garage",
            "9 carURL env CAR_URL",
        ];
        assert_eq!(told(&source.join("\n")), expected);
        assert!(with_text(&source.join("\n"), |text| registered(text).contains("carURL")));
    }
}
