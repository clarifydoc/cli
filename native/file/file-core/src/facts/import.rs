//! What a file loads or runs, and how it stands in the analysis.

use std::borrow::Cow;

use model::Writer;

use super::keys::{flag, text_list};
use crate::records::Record;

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
    /// The TypeScript writes that before the line.
    pub runs_first: bool,
    /// The project calls it by this name; the file has another one.
    pub rewritten: bool,
}

impl<'t> Import<'t> {
    pub fn new(source: impl Into<Cow<'t, str>>, line: u32) -> Self {
        Import { source: source.into(), line, ..Import::default() }
    }

    /// The aliases that the analysis has. An object of the TypeScript takes no text as its `__proto__`.
    fn told_aliases(&self) -> impl Iterator<Item = &(Cow<'t, str>, Cow<'t, str>)> {
        self.aliases.iter().filter(|(name, _)| name != "__proto__")
    }

    /// The name that the module has for a name of the file.
    pub fn own_name<'a>(&'a self, name: &'a str) -> &'a str {
        self.told_aliases().find(|(alias, _)| alias == name).map_or(name, |(_, own)| own)
    }
}

impl Record for Import<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("source").text(&self.source);
        text_list(out.key("specifiers"), &self.specifiers);
        out.key("isDefault").boolean(false);
        out.key("isNamespace").boolean(self.is_namespace);
        out.key("isType").boolean(false);
        flag(out, "executes", self.runs && self.runs_first);
        out.key("line").whole(self.line.into());
        if !self.aliases.is_empty() {
            out.key("aliases").object(|out| self.told_aliases().for_each(|(name, own)| out.key(name).text(own)));
        }
        flag(out, "glob", self.is_glob);
        if self.in_scope {
            out.key("inScope").object(|out| {
                out.key("module").text(&self.source);
            });
        }
        flag(out, "executes", self.runs && !self.runs_first);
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
        assert_eq!((import.own_name("Keeper"), import.own_name("Player")), ("Player", "Player"));
        import = Import { aliases: vec![("__proto__".into(), "Player".into())], is_glob: false, ..import };
        assert_eq!(json(&import), format!(r#"{head},"aliases":{{}}}}"#));
        assert_eq!(import.own_name("__proto__"), "__proto__");
    }
}
