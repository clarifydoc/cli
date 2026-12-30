//! What a file loads or runs, and how it stands in the analysis.

use std::borrow::Cow;

use file_core::Record;
use model::Writer;

use crate::call::{flag, text_list};

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Import<'t> {
    pub source: Cow<'t, str>,
    pub specifiers: Vec<Cow<'t, str>>,
    /// From 1.
    pub line: u32,
    /// It is the module itself, and none of its names.
    pub is_namespace: bool,
    /// The names that the file has for some of them, each with the one that the module has.
    pub aliases: Vec<(Cow<'t, str>, Cow<'t, str>)>,
    /// All names of the module that it lets others see (`use kit::*`).
    pub is_glob: bool,
    /// All names of what it loads stand in the file as if they were its own.
    pub in_scope: bool,
    /// The file runs the other one, and takes nothing of it over.
    pub runs: bool,
    /// The project calls it by this name; the file has another one.
    pub rewritten: bool,
}

impl Record for Import<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("source").text(&self.source);
        text_list(out.key("specifiers"), &self.specifiers);
        out.key("isDefault").boolean(false);
        out.key("isNamespace").boolean(self.is_namespace);
        out.key("isType").boolean(false);
        out.key("line").whole(self.line.into());
        if !self.aliases.is_empty() {
            out.key("aliases").object(|out| self.aliases.iter().for_each(|(name, own)| out.key(name).text(own)));
        }
        flag(out, "glob", self.is_glob);
        if self.in_scope {
            out.key("inScope").object(|out| {
                out.key("module").text(&self.source);
            });
        }
        flag(out, "executes", self.runs);
        flag(out, "rewritten", self.rewritten);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::json;

    #[test]
    fn an_import_says_what_it_brings() {
        let mut import = Import { source: "league::club".into(), specifiers: vec!["Keeper".into()], line: 2, ..Import::default() };
        let head = r#"{"source":"league::club","specifiers":["Keeper"],"isDefault":false,"isNamespace":false,"isType":false,"line":2"#;
        assert_eq!(json(&import), format!("{head}}}"));
        import.aliases = vec![("Keeper".into(), "Player".into())];
        import.is_glob = true;
        assert_eq!(json(&import), format!(r#"{head},"aliases":{{"Keeper":"Player"}},"glob":true}}"#));
    }
}
