//! What a file takes from other modules (`use`), and the modules that it loads (`mod`).

use std::borrow::Cow;

use file_program::{add_once, Forms, Import};
use js_regex::js_regex;
use model::{split_top_level, Split, Tail};

/// The imports of a file, of its whole text: a declaration can have several forms.
///
// port: src/extractors/plugins/rust/imports.ts#extractRustImports@3c2a14ca2a18
pub fn imports<'t>(forms: &'t Forms<'t>) -> Vec<Import<'t>> {
    let text = forms.text;
    let mut all = Vec::new();
    if text.contains("mod ") {
        modules(forms, text, &mut all);
    }
    if text.contains("use ") {
        for found in js_regex!(r"^[ \t]*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);", "gm").match_all(text) {
            let row = forms.row_of(found.start());
            uses(found.get(1).unwrap_or_default(), row as u32 + 1, &mut all);
        }
    }
    all
}

/// `mod tools;` loads a file and gives the name. `#[path = "…"]` on its line, or above it, says which one.
fn modules<'t>(forms: &'t Forms<'t>, text: &'t str, all: &mut Vec<Import<'t>>) {
    let declared = js_regex!(r"^[ \t]*((?:#\[[^\]\n]*\][ \t]*)*)(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*;", "gm");
    for found in declared.match_all(text) {
        let row = forms.row_of(found.start());
        let above = &text[forms.start_of(row.saturating_sub(3))..found.start()];
        let file = js_regex!(r#"#\[\s*path\s*=\s*"([^"]+)"\s*\]"#).first_group(found.get(1).unwrap_or_default()).or_else(|| {
            if !above.contains("path") {
                return None;
            }
            let attributes = js_regex!(r##"#\[\s*path\s*=\s*"([^"]+)"\s*\][ \t\r]*(?:\n[ \t\r]*(?:#\[[^\]\n]*\][ \t\r]*|\/\/[^\n]*)?)*$"##, "g");
            attributes.match_all(above).last().and_then(|found| found.get(1))
        });
        let source = match file {
            Some(file) if file.starts_with('.') => file.into(),
            Some(file) => format!("./{file}").into(),
            None => "self".into(),
        };
        all.push(Import { source, specifiers: vec![found.get(2).unwrap_or_default().into()], line: row as u32 + 1, ..Import::default() });
    }
}

/// What one `use` brings: an import for each module that it names something of, in the order in which it does.
fn uses<'t>(written: &'t str, line: u32, all: &mut Vec<Import<'t>>) {
    let first = all.len();
    let mut leaves = Vec::new();
    expand(collapsed(written), &mut leaves);
    for leaf in leaves {
        let (path, alias) = match leaf.rfind("@as@").filter(|at| js_regex!(r"^\w+$").test(&leaf[at + 4..])) {
            Some(at) => (cut(&leaf, 0, at), Some(cut(&leaf, at + 4, leaf.len()))),
            None => (leaf, None),
        };
        let path = if path.ends_with("::") { cut(&path, 0, path.len() - 2) } else { path };
        if path.ends_with('*') {
            let source = if path.ends_with("::*") { cut(&path, 0, path.len() - 3) } else { path };
            // The names of the module around are no ones that this one lets others see.
            let is_glob = !js_regex!(r"^(?:self|super(?:::super)*)$").test(&*source);
            import_of(all, first, source, line).is_glob |= is_glob;
            continue;
        }
        // `use serde;`: the path is the import.
        let Some(at) = path.rfind("::") else {
            import_of(all, first, path, line);
            continue;
        };
        let original = cut(&path, at + 2, path.len());
        let import = import_of(all, first, cut(&path, 0, at), line);
        if let Some(alias) = alias.as_ref().filter(|alias| *alias != "_" && **alias != original) {
            match import.aliases.iter_mut().find(|(name, _)| name == alias) {
                Some(known) => known.1 = original.clone(),
                None => import.aliases.push((alias.clone(), original.clone())),
            }
        }
        add_once(&mut import.specifiers, alias.unwrap_or(original));
    }
    all[first..].iter_mut().for_each(|import| import.is_namespace = import.specifiers.is_empty());
}

/// The import of a module that this `use` has already, or a new one.
fn import_of<'a, 't>(all: &'a mut Vec<Import<'t>>, first: usize, source: Cow<'t, str>, line: u32) -> &'a mut Import<'t> {
    let at = all[first..].iter().position(|import| import.source == source).map_or(all.len(), |at| first + at);
    if at == all.len() {
        all.push(Import { source, line, ..Import::default() });
    }
    &mut all[at]
}

/// A `use` without comments and blanks. `@as@` stands for ` as `.
fn collapsed(written: &str) -> Cow<'_, str> {
    if !written.contains(model::is_space) && !written.contains("//") {
        return Cow::Borrowed(written);
    }
    let text = js_regex!(r"\/\/[^\n]*", "g").replace(written, "");
    let text = js_regex!(r"\s+as\s+", "g").replace(&*text, "@as@");
    Cow::Owned(text.replace(model::is_space, ""))
}

/// A part of a text, which it borrows as the whole does.
fn cut<'t>(text: &Cow<'t, str>, from: usize, to: usize) -> Cow<'t, str> {
    match text {
        Cow::Borrowed(text) => Cow::Borrowed(&text[from..to]),
        Cow::Owned(text) => Cow::Owned(text[from..to].to_owned()),
    }
}

/// The paths of `a::{b::{c, d}, e}`: `a::b::c`, `a::b::d` and `a::e`.
///
// port: src/extractors/plugins/rust/imports.ts#expand@2f27b8b66741
// port: src/extractors/plugins/rust/imports.ts#splitTop@d5a0aaa7b823
fn expand<'t>(body: Cow<'t, str>, all: &mut Vec<Cow<'t, str>>) {
    let Some(open) = body.find('{') else {
        all.push(body);
        return;
    };
    let mut depth = 0;
    let close = body.bytes().enumerate().skip(open).find(|(_, byte)| {
        depth += i32::from(*byte == b'{') - i32::from(*byte == b'}');
        depth == 0
    });
    let Some((close, _)) = close else { return };
    let prefix = &body[..open];
    let split = Split { brackets: "{}", quotes: "", tail: Tail::Keep, ..Split::default() };
    for part in split_top_level(&body[open + 1..close], split).into_iter().filter(|part| !part.is_empty()) {
        let mut inner = Vec::new();
        expand(Cow::Borrowed(part), &mut inner);
        for leaf in inner {
            // `{self}` alone is the path before the list.
            let leaf = if leaf == "self" { prefix.strip_suffix("::").unwrap_or(prefix).to_owned() } else { [prefix, &*leaf].concat() };
            all.push(leaf.into());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn read(text: &str) -> Vec<String> {
        let told = |import: &Import| {
            let aliases = import.aliases.iter().map(|(name, own)| format!(" {name}={own}")).collect::<String>();
            let marks = [(import.is_glob, " *"), (import.is_namespace, " all")].iter().filter(|mark| mark.0).map(|mark| mark.1).collect::<String>();
            format!("{} {} [{}]{aliases}{marks}", import.line, import.source, import.specifiers.join(","))
        };
        with_forms(text, |forms| imports(forms).iter().map(told).collect())
    }

    #[test]
    fn a_use_brings_names_of_modules() {
        assert_eq!(read("use league::Club;\n  pub(crate) use serde;"), ["1 league [Club]", "2 serde [] all"]);
        assert_eq!(
            read("\nuse league::{\n    club::{self, Keeper as Goalie}, // the first\n    cup::Round,\n    club::Club,\n};"),
            ["2 league [club]", "2 league::club [Goalie,Club] Goalie=Keeper", "2 league::cup [Round]"]
        );
        assert_eq!(read("use a::{self as b, Kit as _, Kit as Kit};use c::d;"), ["1 a [b,_,Kit] b=self"]);
        assert_eq!(read("use super::*;\nuse kit::*;\nuse kit::{*, Shirt};"), ["1 super [] all", "2 kit [] * all", "3 kit [Shirt] *"]);
        assert_eq!(read("use a::{b;"), [""; 0]);
    }

    #[test]
    fn a_module_is_loaded_by_its_name_or_by_a_path() {
        assert_eq!(read("mod tools;\npub(crate) mod r#type;\nmod here { }"), ["1 self [tools]", "2 self [type]"]);
        assert_eq!(read("#[path = \"kit/a.rs\"] mod kit;\n#[path = \"../b.rs\"]\n// one\n#[cfg(test)]\nmod b;"), ["1 ./kit/a.rs [kit]", "5 ../b.rs [b]"]);
        assert_eq!(read("#[path = \"a.rs\"]\nfn a() {}\nmod b;"), ["3 self [b]"]);
    }
}
