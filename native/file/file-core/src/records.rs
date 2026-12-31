//! What a language reads besides functions and imports. The types are its own: a record writes itself, and [`Facts`] puts
//! the lists where the analysis has them and works out what follows from them.

use model::Writer;

use crate::facts::{Class, Relation};
use crate::references::References;

/// A fact of a list of the analysis: one object.
pub trait Record {
    /// Writes its keys, in the order in which the TypeScript sets them.
    fn write(&self, out: &mut Writer);
}

/// Writes a record as an item of a list.
pub fn write_record<R: Record>(out: &mut Writer, record: &R) {
    out.object(|out| record.write(out));
}

/// What a record of a call says first. It calls nothing itself.
pub fn call_head(out: &mut Writer, kind: &str, name: &str, target: &str, line: usize) {
    out.key("kind").text(kind);
    out.key("name").text(name);
    out.key("target").text(target);
    out.key("calls").empty_list();
    out.key("line").whole(line as i64);
}

/// The lists that every analysis has, where they stand in it.
pub const LISTS: [&str; 8] = ["routes", "dataSources", "dataMutations", "subComponents", "interactiveElements", "templateTree", "events", "screens"];

/// What stands behind them where there is something in it. The texts of constants (`stringConstants`) are none of them, and
/// who gives `moduleValues` has taken every credential out of them first: nothing here does.
// port: src/core/regex-extractor.ts#extractWithRegex@7a83b8d36ec7
pub const FURTHER_LISTS: [&str; 36] = [
    "routeFacts",
    "uiComponents",
    "navigationHelpers",
    "pathReferences",
    "diBindings",
    "addressedTypes",
    "testTargets",
    "declaredModules",
    "handedOnTypes",
    "testSuites",
    "typeAliases",
    "collectionTypes",
    "namespaceAliases",
    "inlineNamespaces",
    "namespaceBodies",
    "templateParameterNames",
    "renamingMacros",
    "macros",
    "projectGlobals",
    "implicitMembers",
    "openNamespaces",
    "packageClause",
    "messageHandlers",
    "channelBindings",
    "entryPoints",
    "httpClientRegistrations",
    "httpClientRebases",
    "pathArgCalls",
    "configKeyReads",
    "moduleValues",
    "ambiguousModuleValues",
    "moduleBindings",
    "packageVariables",
    "moduleValueFlow",
    "entityRelations",
    "schemaOps",
];

/// The facts of a file as they come in: each list is JSON at once, so the records need not outlast the reading.
pub struct Facts<'a> {
    path: &'a str,
    in_test: bool,
    builtin_types: &'a [&'a str],
    lists: Vec<(&'static str, String)>,
    /// What is given now changes an analysis that is there ([`Facts::after`]).
    is_after: bool,
    /// Why the file cannot be read here.
    pub(crate) failed: Option<String>,
    /// Two lists that the functions stand in too: the items of one, and the other.
    pub(crate) exports: Writer,
    pub(crate) references: References<'a>,
}

impl<'a> Facts<'a> {
    pub fn new(path: &'a str, in_test: bool, builtin_types: &'a [&'a str]) -> Facts<'a> {
        Facts {
            path,
            in_test,
            builtin_types,
            lists: Vec::new(),
            is_after: false,
            failed: None,
            exports: Writer::default(),
            references: References::new(path, builtin_types),
        }
    }

    /// The file cannot be read here, and why. TypeScript reads it then, or says what is wrong with it.
    pub fn fail(&mut self, why: &str) {
        self.failed = Some(why.to_string());
    }

    /// What is given from here on is what the language makes of its own analysis once that is there (`postExtract` in
    /// TypeScript). A list with records takes the place of the one before it, and one that no other language has stands behind
    /// all others. The exports stay. The classes are taken as they are, also when there are none.
    pub fn after(&mut self) {
        self.is_after = true;
    }

    /// Gives the list `key` its records; those of `classes` go through [`Facts::classes`]. Nothing serves a
    /// route of a test, so there are none in a file of test code.
    pub fn list<R: Record>(&mut self, key: &'static str, records: &[R]) {
        assert!(key != "classes", "classes are given with `Facts::classes`");
        self.put(key, records);
    }

    /// Gives `key` its value where that is no list of records.
    pub fn value(&mut self, key: &'static str, write: impl FnOnce(&mut Writer)) {
        assert!((self.is_after || FURTHER_LISTS.contains(&key)) && self.take(key).is_none(), "{key} has no place, or its value");
        let mut out = Writer::default();
        write(&mut out);
        self.lists.push((key, out.finish()));
    }

    /// Gives `key` its list of texts, if there is something in it.
    pub fn texts<S: AsRef<str>>(&mut self, key: &'static str, texts: &[S]) {
        if !texts.is_empty() {
            self.value(key, |out| out.list(texts, |out, text| out.text(text.as_ref())));
        }
    }

    fn put<R: Record>(&mut self, key: &'static str, records: &[R]) {
        assert!(self.is_after || key == "classes" || LISTS.contains(&key) || FURTHER_LISTS.contains(&key), "{key} is no list of an analysis");
        if records.is_empty() || (self.in_test && key == "routes") {
            return;
        }
        let before = self.take(key);
        assert!(self.is_after || before.is_none(), "{key} has its records");
        let mut out = Writer::default();
        out.list(records, write_record);
        self.lists.push((key, out.finish()));
    }

    /// Gives the classes and what their fields stand for. Each class is an export of the file, and names the types of its
    /// fields.
    pub fn classes(&mut self, classes: &[Class], relations: &[Relation]) {
        if self.is_after {
            self.take("classes");
            self.references = References::new(self.path, self.builtin_types);
        } else {
            // port: src/extractors/plugins/shared/regex-base.ts#deriveExportsFromFnClasses@b2e56af745a9
            classes.iter().for_each(|class| write_export(&mut self.exports, &class.name, "class", class.line));
        }
        self.put("classes", classes);
        self.put("entityRelations", relations);
        self.references.classes(classes, relations);
    }

    /// Writes the lists where an analysis has them. Each is dropped once it stands there.
    pub fn write_lists(&mut self, out: &mut Writer) {
        self.write_list("classes", out);
        self.write_first_lists(out);
        self.write_further_lists(out);
        self.write_own_lists(out);
    }

    /// Writes the lists behind the classes that every analysis has.
    pub fn write_first_lists(&mut self, out: &mut Writer) {
        for key in LISTS {
            self.write_list(key, out);
        }
    }

    fn write_list(&mut self, key: &'static str, out: &mut Writer) {
        match self.take(key) {
            Some(list) => out.key(key).json(&list),
            None => out.key(key).empty_list(),
        }
    }

    /// Writes what stands behind them.
    pub fn write_further_lists(&mut self, out: &mut Writer) {
        for key in FURTHER_LISTS {
            if let Some(list) = self.take(key) {
                out.key(key).json(&list);
            }
        }
    }

    /// Writes those that no other language has. They are given after the others ([`Facts::after`]).
    pub fn write_own_lists(&mut self, out: &mut Writer) {
        self.lists.drain(..).for_each(|(key, list)| out.key(key).json(&list));
    }

    fn take(&mut self, key: &str) -> Option<String> {
        let at = self.lists.iter().position(|list| list.0 == key)?;
        Some(self.lists.remove(at).1)
    }

    /// The JSON of a list that was given records.
    #[cfg(test)]
    pub(crate) fn of(&self, key: &str) -> Option<&str> {
        self.lists.iter().find(|list| list.0 == key).map(|list| &*list.1)
    }
}

/// Writes an export as the next item of a list.
pub fn write_export(out: &mut Writer, name: &str, kind: &str, line: u32) {
    out.item();
    out.object(|out| {
        out.key("name").text(name);
        out.key("kind").text(kind);
        out.key("line").whole(line.into());
    });
}
