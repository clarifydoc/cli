//! The address that a client's call is given (`client.get(url)`), where the call does not write it out: a variable, a `format!`,
//! or a function of the file that makes it.

use std::borrow::Cow;

use file_program::Forms;
use js_regex::{dynamic, js_regex};
use model::{is_space, trim, trim_end};

use crate::format_text::render_format;
use crate::syntax::{arguments, closing};
use crate::url_helpers::without_reference;

/// What there is to say of an argument.
#[derive(Debug, PartialEq, Eq)]
pub enum Address {
    /// It is written in some other way.
    Other,
    /// It is written in this way, and nobody can tell the address.
    Unknown,
    Is(String),
}

impl From<Option<String>> for Address {
    fn from(address: Option<String>) -> Self {
        address.map_or(Address::Unknown, Address::Is)
    }
}

/// The address in a variable, from its `let` above the call: a text, or a `format!` with its arguments in their places.
/// `in_function`: a `let` of another function is not looked at.
///
// port: src/extractors/plugins/rust/data-sources.ts#urlOfLocal@5299ea825668
// port: src/extractors/plugins/rust/data-sources.ts#FN_HEAD_RE@a9bf270e3492
pub fn of_variable<'t>(forms: &Forms<'t>, row: usize, name: &str, in_function: bool) -> Option<Cow<'t, str>> {
    let mut pattern = None;
    for above in (row.saturating_sub(80)..=row).rev() {
        let line = forms.raw[above].text;
        let bound = (line.contains("let") && line.contains(name)).then(|| {
            let made = || dynamic(&[r"\blet\s+(?:mut\s+)?", name, r"\s*(?::[^=]+)?=\s*(.*)$"].concat(), "").expect("a name is a pattern");
            pattern.get_or_insert_with(made).first_group(line)
        });
        if let Some(value) = bound.flatten() {
            return of_value(forms, above, value);
        }
        // What stands above the head of the function is of another one.
        if in_function && js_regex!(r#"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s"#).test(line) {
            return None;
        }
    }
    None
}

/// The address in a value that begins on a line and ends at a `;`, twenty lines on at most.
fn of_value<'t>(forms: &Forms<'t>, row: usize, value: &'t str) -> Option<Cow<'t, str>> {
    let mut whole = Cow::Borrowed(value);
    for below in forms.raw.iter().take(row + 20).skip(row + 1) {
        if trim_end(&whole).ends_with(';') {
            break;
        }
        let whole = whole.to_mut();
        whole.push(' ');
        whole.push_str(trim(below.text));
    }
    let literal = js_regex!(r#"^"([^"]+)"(?:\.to_(?:string|owned)\(\))?$"#);
    match whole {
        Cow::Borrowed(value) => match literal.first_group(without_end(value)) {
            Some(text) => Some(Cow::Borrowed(text)),
            None => formatted(without_end(value)).map(Cow::Owned),
        },
        Cow::Owned(value) => {
            let value = without_end(&value);
            literal.first_group(value).map(str::to_owned).or_else(|| formatted(value)).map(Cow::Owned)
        }
    }
}

fn without_end(value: &str) -> &str {
    trim(trim_end(value).strip_suffix(';').unwrap_or(value))
}

/// The text of a value that is `format!("…", …)` and no more.
///
// port: src/extractors/plugins/rust/data-sources.ts#renderInlineFormat@fafb2d1a677a
fn formatted(value: &str) -> Option<String> {
    let call = js_regex!(r#"^format!\s*\(\s*"([^"]*)"\s*,?([\s\S]*)\)$"#).exec(value, 0)?;
    render_format(call.get(1)?, &arguments(call.get(2)?))
}

/// The address `${base}/clubs` with what the variable `base` holds, where that is an address too.
///
// port: src/extractors/plugins/rust/data-sources.ts#withLocalBase@595c93cec274
fn with_its_base(forms: &Forms, row: usize, address: String) -> String {
    let Some(hole) = js_regex!(r"^\$\{([A-Za-z_]\w*)\}(?=\/)").exec(&*address, 0) else { return address };
    let base = hole.get(1).and_then(|name| of_variable(forms, row, name, true));
    match base.filter(|base| js_regex!(r"^(?:[a-z][a-z0-9+.-]*:\/\/|\/)", "i").test(&**base)) {
        Some(base) => [base.trim_end_matches('/'), &address[hole.end()..]].concat(),
        None => address,
    }
}

/// The address of `client.get(format!("{}/v1/clubs", self.club_url))`. The arguments can stand on the eight lines below.
/// `verb_at`: the place in the line that the call begins at.
///
// port: src/extractors/plugins/rust/data-sources.ts#urlOfInlineFormat@babd7199fbfe
// port: src/extractors/plugins/rust/data-sources.ts#FORMAT_ARGUMENT_LINES@7b26186749dc
pub fn of_format(forms: &Forms, row: usize, verb_at: usize) -> Address {
    let Some(open) = forms.raw[row].text[verb_at..].find('(') else { return Address::Other };
    let text = &forms.rows(forms.text, row, row + 9)[verb_at + open + 1..];
    let Some(head) = js_regex!(r"^\s*&?\s*format!\s*\(").exec(text, 0) else { return Address::Other };
    let Some(close) = closing(text, head.end() - 1) else { return Address::Unknown };
    // What follows it makes another text of it.
    if !js_regex!(r"^\s*[,)]").test(&text[close + 1..]) {
        return Address::Unknown;
    }
    let call = js_regex!(r#"^\s*"([^"]*)"\s*,?([\s\S]*)$"#).exec(&text[head.end()..close], 0);
    let address = call.and_then(|call| render_format(call.get(1)?, &arguments(call.get(2)?)));
    // `club:{}` is a key.
    let is_address = |text: &String| js_regex!(r"^(?:[a-z][a-z0-9+.-]*:\/\/|\/|\$\{[^}]*\}\/)", "i").test(&**text);
    address.filter(is_address).map(|address| with_its_base(forms, row, address)).into()
}

/// The address that a function of the file makes of its arguments: `client.get(club_url(&self.base, id))`,
/// `self.club_url("/v2")?`. One that the file has from elsewhere is a hole that says the call: `${urls.club_url(id)}`.
///
// port: src/extractors/plugins/rust/data-sources.ts#urlOfHelperCall@7650d4bfdba5
// port: src/extractors/plugins/rust/data-sources.ts#joinedText@4b2e3bb189e0
pub fn of_helper(text: &str, line: &str, verb_at: usize) -> Address {
    let Some(open) = line[verb_at..].find('(') else { return Address::Other };
    let given = &line[verb_at + open + 1..];
    let Some(call) = js_regex!(r"^\s*&?\s*(?:(self)\.)?((?:[A-Za-z_]\w*::)*)([A-Za-z_]\w*)\s*\(").exec(given, 0) else { return Address::Other };
    let (path, name) = (call.get(2).unwrap_or_default(), call.get(3).unwrap_or_default());
    let is_on_self = call.get(1).is_some();
    // A method of a type of the file.
    let is_method = is_on_self || path == "Self::";
    let modules: Vec<&str> = path.split("::").filter(|part| !part.is_empty() && *part != "self" && !(is_method && *part == "Self")).collect();
    let rest = &given[call.end()..];
    let Some(end) = list_end(rest) else { return Address::Unknown };
    let mut written: Vec<&str> = arguments(&rest[..end]).into_iter().map(|argument| without_reference(trim(argument))).collect();
    if is_method && !is_on_self && written.first() == Some(&"self") {
        written.remove(0);
    }
    let is_all = js_regex!(r"^\s*\??\s*(?:[,)]|$)").test(&rest[end + 1..]);
    let is_text = |argument: &&str| js_regex!(r#"^"[^"]*"$"#).test(*argument) || js_regex!(r#"^format!\s*\(\s*""#).test(*argument);
    if is_method && !(is_all && written.iter().all(is_text)) {
        return Address::Other;
    }
    let is_name = "a name is a pattern";
    let head = dynamic(&[r"(?:^|\n)[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+", name, r"\s*(?:<[^>]*>\s*)?\("].concat(), "").expect(is_name);
    let Some(head) = modules.is_empty().then(|| head.exec(text, 0)).flatten() else {
        // The file says where it has it from: a `use` of it, or a `use` or `mod` of the module before it.
        let of = modules.last().copied().unwrap_or(name);
        let says = dynamic(&[r"(?:^|\n)[ \t]*(?:pub(?:\([^)]*\))?\s+)?(?:use\b[^;]*\b", of, r"\b[^;]*;|mod\s+", of, r"\b)"].concat(), "").expect(is_name);
        let (module, dot) = modules.last().map_or(("", ""), |module| (*module, "."));
        return says.test(text).then(|| ["${", module, dot, name, "(", &written.join(", "), ")}"].concat()).into();
    };
    // A second function of that name, and nobody can tell which one is called.
    if dynamic(&[r"\bfn\s+", name, r"\s*[(<]"].concat(), "").expect(is_name).test(&text[head.end()..]) {
        return Address::Unknown;
    }
    made_by(text, head.end(), &written, is_all).into()
}

/// Where the bracket is closed that stands before a text.
fn list_end(rest: &str) -> Option<usize> {
    let mut depth = 1;
    rest.bytes().position(|byte| {
        match byte {
            b'(' => depth += 1,
            b')' => depth -= 1,
            _ => {}
        }
        depth == 0
    })
}

/// The address that a function makes whose parameters begin at `from`. `is_all`: the call is the whole argument.
fn made_by(text: &str, from: usize, given: &[&str], is_all: bool) -> Option<String> {
    let params_end = closing(text, from - 1)?;
    let open = params_end + js_regex!(r"^[^{;]*\{").exec(&text[params_end + 1..], 0)?.end();
    let params = arguments(&text[from..params_end]).into_iter().map(|param| {
        let name = trim(trim(param).split(':').next().unwrap_or_default());
        js_regex!(r"^mut\s+").exec(name, 0).map_or(name, |found| &name[found.end()..])
    });
    let params: Vec<&str> = params.filter(|name| !name.is_empty() && *name != "self" && !js_regex!(r"^&?\s*(?:mut\s+)?self$").test(*name)).collect();
    if params.len() != given.len() {
        return None;
    }
    let body = without_ok(&text[open + 1..closing(text, open)?]);
    let format = js_regex!(r#"^\s*(?:return\s+)?format!\s*\(\s*"([^"]*)"\s*,?([\s\S]*)\)\s*;?\s*$"#);
    // `self.base.join(path)`: the base, a `/` and the path, or the path alone if that is an address.
    let join = js_regex!(
        r#"^\s*(?:return\s+)?(?:&\s*)?((?:self\.)?[A-Za-z_]\w*)\.join\(\s*&?\s*([A-Za-z_]\w*)\s*\)(?:\s*\?|\.unwrap\(\)|\.expect\("[^"]*"\)|\.to_string\(\)|\.as_str\(\))*\s*;?\s*$"#
    );
    let (template, joined) = match format.exec(&*body, 0) {
        Some(found) => (render_format(found.get(1)?, &arguments(found.get(2)?))?, None),
        None => {
            let found = join.exec(&*body, 0).filter(|_| is_all)?;
            let (base, path) = (found.get(1)?, found.get(2)?);
            (["${", base, "}/${", path, "}"].concat(), Some(path))
        }
    };
    let mut is_address = false;
    let filled = js_regex!(r"\$\{([A-Za-z_]\w*)\}", "g").replace_with(&*template, |hole| {
        let name = hole.get(1).unwrap_or_default();
        let Some(argument) = params.iter().position(|param| *param == name).map(|at| given[at]) else { return Cow::Borrowed(hole.as_str()) };
        let value = value_of(argument);
        if joined != Some(name) {
            return value;
        }
        is_address |= js_regex!(r"^(?:[a-z][a-z0-9+.-]*:|\/\/)", "i").test(&*value);
        match value {
            Cow::Borrowed(value) => Cow::Borrowed(value.strip_prefix('/').unwrap_or(value)),
            Cow::Owned(value) => Cow::Owned(value.strip_prefix('/').map(str::to_owned).unwrap_or(value)),
        }
    });
    (!is_address).then_some(filled)
}

/// A text or a number as it is written, a `format!` with its arguments, and all else as a hole.
fn value_of(argument: &str) -> Cow<'_, str> {
    if let Some(text) = js_regex!(r#"^"([^"]*)"$"#).first_group(argument) {
        return Cow::Borrowed(text);
    }
    if let Some(text) = formatted(argument) {
        return Cow::Owned(text);
    }
    if !argument.is_empty() && argument.bytes().all(|byte| byte.is_ascii_digit()) {
        return Cow::Borrowed(argument);
    }
    Cow::Owned(["${", &argument.replace(is_space, ""), "}"].concat())
}

/// A body `Ok(…)` as what stands in it.
///
// port: src/extractors/plugins/rust/data-sources.ts#unwrapOk@be24421c5704
fn without_ok(body: &str) -> Cow<'_, str> {
    let found = js_regex!(r"^(\s*(?:return\s+)?)Ok\s*\(([\s\S]*)\)(\s*;?\s*)$").exec(body, 0);
    match found.as_ref().and_then(|found| Some((found.span(2)?, found))) {
        Some((held, found)) if closing(&body[..=held.end], held.start - 1) == Some(held.end) => {
            Cow::Owned([found.get(1), found.get(2), found.get(3)].into_iter().flatten().collect())
        }
        _ => Cow::Borrowed(body),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    /// What a text says of the first call `.get(` in it.
    fn told(text: &str, read: impl Fn(&Forms, usize, usize) -> Address) -> String {
        with_forms(text, |forms| {
            let at = text.find(".get(").unwrap();
            let row = forms.row_of(at);
            match read(forms, row, at - forms.start_of(row)) {
                Address::Is(address) => address,
                other => format!("{other:?}"),
            }
        })
    }

    fn helper(text: &str) -> String {
        told(text, |forms, row, at| of_helper(forms.text, forms.raw[row].text, at))
    }

    fn format(text: &str) -> String {
        told(text, of_format)
    }

    #[test]
    fn a_variable_holds_an_address() {
        let text = "fn a() {\n let url = \"/a\";\n}\nfn b() {\n let mut club: Url = format!(\n  \"{}/clubs\",\n  base,\n ) ;\n let kit = \"/kit\".to_owned(); \n let car = garage;\n let far = \"/far\"\n}\n";
        with_forms(text, |forms| {
            let of = |name, in_function| of_variable(forms, 11, name, in_function).unwrap_or_default().into_owned();
            assert_eq!(
                [of("url", false), of("url", true), of("club", true), of("kit", true), of("car", true), of("far", true)],
                ["/a", "", "${base}/clubs", "/kit", "", ""]
            );
        });
        let far = |lines: usize| with_forms(&["let url = \"/a\";", &"\n".repeat(lines)].concat(), |forms| of_variable(forms, lines, "url", false).is_some());
        assert_eq!((far(80), far(81)), (true, false));
        let long =
            |lines: usize| with_forms(&["let url = format!(\"/a\"", &"\n".repeat(lines), ");"].concat(), |forms| of_variable(forms, 0, "url", false).is_some());
        assert_eq!((long(19), long(20)), (true, false));
    }

    #[test]
    fn a_format_makes_an_address() {
        assert_eq!(format("c.get(format!(\n \"{}/clubs/{}\",\n self.base, \"a\"))"), "${self.base}/clubs/a");
        assert_eq!(format("let base = \"http://a//\";\nc.get(&format!(\"{base}/clubs\"), 1)"), "http://a/clubs");
        assert_eq!(format("let base = other;\nc.get(&format!(\"{base}/clubs\"), 1)"), "${base}/clubs");
        assert_eq!(format("c.get(url)"), "Other");
        assert_eq!(["c.get(format!(\"club:{}\", id))", "c.get(format!(\"/a\") + b)", "c.get(format!(\"/a\"", "c.get(format!(A))"].map(format), ["Unknown"; 4]);
        let far = |lines| format(&["c.get(format!(\"/a\"", &"\n".repeat(lines), "))"].concat());
        assert_eq!([far(8), far(9)], ["/a", "Unknown"]);
    }

    const CLUB: &str = "pub fn club_url<T>(base: &str, mut id: u32) -> String {\n    return format!(\"{}/clubs/{id}/{other}\", base);\n}\n";
    const ON_SELF: &str = "impl Api {\n  fn url(&self, path: &str) -> Result<Url> { Ok(self.base.join(path)?) }\n";

    #[test]
    fn a_function_of_the_file_makes_an_address() {
        let of = |call: &str| helper(&[CLUB, "c", call].concat());
        assert_eq!(of(".get(club_url(&mut self . base, 7))"), "${self.base}/clubs/7/${other}");
        assert_eq!(of(".get(club_url(\"/a\", format!(\"b{}\", 1)).x())"), "/a/clubs/b${1}/${other}");
        assert_eq!([of(".get(club_url(a))"), of(".get(club_url(a, b"), of(".get(cup_url(a, b))")], ["Unknown"; 3]);
        assert_eq!([of(".get(club)"), of(".get(self.club_url(a, b))")], ["Other"; 2]);
        assert_eq!(helper(&[CLUB, "fn club_url() {}\nc.get(club_url(a, b))"].concat()), "Unknown");
        assert_eq!(helper("fn a(id: u8);\nc.get(a(1))"), "Unknown");
        assert_eq!(helper("fn a(id: u8) { let b = 1; format!(\"/a\") }\nc.get(a(1))"), "Unknown");
    }

    #[test]
    fn a_method_of_the_file_joins_a_path_to_its_base() {
        let of = |call: &str| helper(&[ON_SELF, "c.get(", call].concat());
        assert_eq!(
            [of("self.url(\"/v2/clubs\")?)"), of("Self::url(self, \"clubs\"), 1)"), of("self.url(\"https://a/b\"))")],
            ["${self.base}/v2/clubs", "${self.base}/clubs", "Unknown"]
        );
        assert_eq!([of("self.url(path))"), of("self.url(\"a\").x())")], ["Other"; 2]);
        assert_eq!(helper("fn url(path: &str) -> Url { BASE.join(path).unwrap() }\nc.get(url(path).x())"), "Unknown");
    }

    #[test]
    fn a_function_from_elsewhere_is_a_hole() {
        assert_eq!(helper("use a::{club_url};\nc.get(club_url(&id, 1))"), "${club_url(id, 1)}");
        assert_eq!(helper("mod urls;\nc.get(crate::urls::club_url(id))"), "${urls.club_url(id)}");
        assert_eq!(helper("c.get(urls::club_url(id))"), "Unknown");
    }

    #[test]
    fn an_ok_is_taken_off() {
        assert_eq!([" Ok(a(1)) ; ", "return Ok (a)", "Ok(a) + (b)", "Ok(\"(\")", "a"].map(without_ok), [" a(1) ; ", "return a", "Ok(a) + (b)", "\"(\"", "a"]);
    }
}
