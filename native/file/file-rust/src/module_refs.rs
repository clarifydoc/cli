//! The files that a file loads: `mod pitch;`, `#[path = "…"]` and `include!("…")`.
//!
//! Each is a text: `mod:<name>`, `path:<file>`, `include:<file>` of the directory of the file, and `include:/<file>` of the
//! one of its crate.

use file_core::Line;
use file_program::Forms;
use js_regex::js_regex;
use model::trim;

/// How many lines an `include!` can have.
// port: src/extractors/plugins/rust/module-refs.ts#INCLUDE_LINES@cbc0865aee97
const INCLUDE_LINES: usize = 8;

/// A line up to its first `//`, in a string as well.
fn before_slashes(line: &str) -> &str {
    js_regex!(r"\/\/.*$").exec(line, 0).map_or(line, |comment| &line[..comment.start()])
}

/// A line without its comment and without what stands between quotes.
///
// port: src/extractors/plugins/rust/module-refs.ts#stripCommentsAndStrings@c3dedb8997eb
fn stripped(line: &str) -> String {
    let line = js_regex!(r#""(?:[^"\\]|\\.)*""#, "g").replace(line, "\"\"");
    let line = js_regex!(r"'(?:[^'\\]|\\.)'", "g").replace(&*line, "''");
    trim(before_slashes(&line)).to_owned()
}

/// A module that is written in the file and goes on.
struct Inline {
    name: String,
    depth: i32,
    /// The directory of the modules in it, where the file says it.
    directory: Option<String>,
}

/// The paths that the attributes above an item say.
#[derive(Default)]
struct Paths {
    own: Option<String>,
    /// Those that hold under a condition.
    others: Vec<String>,
}

/// An attribute that is being read: it can go on over lines.
#[derive(Default)]
struct Attribute {
    text: String,
    brackets: i32,
}

impl Attribute {
    /// Takes the next line, and says the paths of an attribute that ends on it.
    fn take(&mut self, line: &Line, code: &str, paths: &mut Paths) {
        self.text.push_str(trim(line.text));
        self.text.push(' ');
        self.brackets += code.bytes().map(|byte| i32::from(byte == b'[') - i32::from(byte == b']')).sum::<i32>();
        if self.brackets > 0 {
            return;
        }
        if let Some(path) = js_regex!(r#"#\[\s*path\s*=\s*"([^"]+)"\s*\]"#).first_group(&*self.text) {
            paths.own = Some(path.to_owned());
        }
        if js_regex!(r"#\[\s*cfg_attr\b").test(&*self.text) {
            let all = js_regex!(r#",\s*path\s*=\s*"([^"]+\.rs)""#, "g").match_all(&*self.text).filter_map(|path| path.get(1).map(str::to_owned));
            paths.others.extend(all);
        }
        *self = Attribute::default();
    }
}

fn is_told(line: &str) -> bool {
    // port: src/extractors/plugins/rust/module-refs.ts#REFERENCE@791ac45057dd
    (line.contains("mod") || line.contains("include!")) && js_regex!(r"\bmod\s+(?:r#)?[A-Za-z_]\w*\s*;|\binclude!").test(line)
}

// port: src/extractors/plugins/rust/module-refs.ts#extractRustModuleRefs@d5e621e67312
pub fn files(forms: &Forms) -> Vec<String> {
    let mut out = Vec::new();
    if !forms.raw.iter().any(|line| is_told(line.text)) {
        return out;
    }
    let mut paths = Paths::default();
    let mut attribute = Attribute::default();
    let mut inline: Vec<Inline> = Vec::new();
    let mut depth = 0;
    for (row, whole) in forms.raw.iter().enumerate() {
        let line = stripped(whole.text);
        let in_attribute = attribute.brackets > 0 || line.starts_with("#[");
        if in_attribute {
            attribute.take(whole, &line, &mut paths);
        }
        // Several can stand on a line.
        let mut rest = &*line;
        let mut is_declared = false;
        while let Some(found) =
            js_regex!(r"^(?:#\[[^\]]*\]\s*)*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(?:r#)?([A-Za-z_]\w*)\s*(;|\{)").exec(rest, 0).filter(|_| rest.contains("mod"))
        {
            is_declared = true;
            let name = found.get(1).unwrap_or_default().to_owned();
            let is_file = found.get(2) == Some(";");
            rest = if is_file { trim(&rest[found.end()..]) } else { "" };
            let Paths { own, others } = std::mem::take(&mut paths);
            if is_file {
                add_file(&mut out, &inline, &name, own, others);
                continue;
            }
            let around = inline.last().map(|module| module.directory.clone());
            let directory = match around {
                None => own,
                // It depends on where the file is, and no text here says that.
                Some(None) => None,
                Some(Some(above)) => Some([above, own.unwrap_or_else(|| name.clone())].join("/")),
            };
            inline.push(Inline { name, depth, directory });
        }
        // An attribute is one of the next item alone.
        if !is_declared && !line.is_empty() && !in_attribute {
            paths = Paths::default();
        }
        if line.contains("include!") {
            add_included(&mut out, forms, row);
        }
        for byte in line.bytes() {
            match byte {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    while inline.last().is_some_and(|module| depth <= module.depth) {
                        inline.pop();
                    }
                }
                _ => {}
            }
        }
    }
    let mut known = lookup::LookupSet::new();
    out.retain(|file| known.insert(file.clone()));
    out
}

fn add_file(out: &mut Vec<String>, inline: &[Inline], name: &str, own: Option<String>, others: Vec<String>) {
    if let Some(directory) = inline.last().and_then(|module| module.directory.as_ref()) {
        let path = |file: String| ["path:", directory, "/", &file].concat();
        out.extend(others.into_iter().map(path));
        match own {
            Some(file) => out.push(path(file)),
            None => out.extend([path([name, ".rs"].concat()), path([name, "/mod.rs"].concat())]),
        }
        return;
    }
    out.extend(others.into_iter().map(|file| ["path:", &file].concat()));
    out.push(match own {
        Some(file) => ["path:", &file].concat(),
        None => inline.iter().map(|module| &*module.name).chain([name]).fold(
            "mod:".to_owned(),
            |all, part| {
                if all.ends_with(':') {
                    all + part
                } else {
                    all + "/" + part
                }
            },
        ),
    });
}

fn add_included(out: &mut Vec<String>, forms: &Forms, row: usize) {
    let text = forms.rows(forms.text, row, (row + INCLUDE_LINES).min(forms.count()));
    let length = forms.raw[row].text.len();
    // port: src/extractors/plugins/rust/module-refs.ts#INCLUDED@8a6bad1cea2d
    let included =
        js_regex!(r#"\binclude!\s*[({[]\s*(?:"([^"\n]+\.rs)"|concat!\s*[({[]\s*env!\s*\(\s*"CARGO_MANIFEST_DIR"\s*\)\s*,\s*"\/([^"\n]+\.rs)")"#, "g");
    out.extend(included.match_all(text).take_while(|found| found.start() < length).map(|found| match found.get(1) {
        Some(file) => ["include:", file].concat(),
        None => ["include:/", found.get(2).unwrap_or_default()].concat(),
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_module_is_loaded_from_where_its_attributes_say() {
        let read = |text| with_forms(text, files);
        assert_eq!(
            read("mod pitch; pub(crate) mod r#stand;\n// mod old;\nmod home {\n  mod kit;\n  mod away { mod kit; }\n}\nmod kit;\nmod kit;"),
            ["mod:pitch", "mod:stand", "mod:home/kit", "mod:kit"]
        );
        assert_eq!(read("#[path = \"a/b.rs\"]\n\nmod pitch;\n#[path = \"a.rs\"]\nfn kick() {}\nmod ball;"), ["path:a/b.rs", "mod:ball"]);
        assert_eq!(read("#[cfg_attr(\n  unix,\n  path = \"unix.rs\"\n)]\nmod pitch;"), ["path:unix.rs", "mod:pitch"]);
        assert_eq!(
            read("#[path = \"home\"]\nmod home {\n  mod kit;\n  #[path = \"b.rs\"] mod ball;\n  mod away {\n mod van; } }"),
            ["path:home/kit.rs", "path:home/kit/mod.rs", "path:home/b.rs", "path:home/away/van.rs", "path:home/away/van/mod.rs"]
        );
    }

    #[test]
    fn a_text_is_included() {
        let text =
            "include!(\"kit.rs\"); include!{ concat!(env!(\"CARGO_MANIFEST_DIR\"), \"/src/pitch.rs\") }\ninclude!(\n  \"ball.rs\"\n);\ninclude!(\"a.txt\");";
        assert_eq!(with_forms(text, files), ["include:kit.rs", "include:/src/pitch.rs", "include:ball.rs"]);
    }
}
