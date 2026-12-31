//! What a language reads besides functions and imports. The types are its own: a record writes itself, and [`Facts`] puts
//! the lists where the analysis has them and works out what follows from them.

use std::borrow::Cow;

use lookup::{LookupMap, LookupSet};
use model::type_text::bare_supertype_name;
use model::Writer;

use crate::type_names::type_names;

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

/// A record of the list `classes`. Its methods and its type parameters are not asked for: no language that is read so far
/// has any.
#[derive(Default)]
pub struct Class<'t> {
    pub name: &'t str,
    /// The first of those it takes something over from, and the others.
    pub extends: Option<&'t str>,
    pub implements: Vec<&'t str>,
    /// What it is: `entity` for one whose fields hold data.
    pub markers: &'static [&'static str],
    pub fields: Vec<Field<'t>>,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
}

/// A field of a class.
#[derive(Default)]
pub struct Field<'t> {
    pub name: &'t str,
    /// Its type as it is written, where one is.
    pub of: Option<Cow<'t, str>>,
    pub read_only: bool,
    /// It is never without a value.
    pub required: bool,
    /// The field of another type that it is said to be a copy of.
    pub copy_of: Option<&'t str>,
}

impl Record for Class<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("extends").text_or_null(self.extends);
        out.key("implements").list(&self.implements, |out, name| out.text(name));
        out.key("decorators").empty_list();
        out.key("markers").list(self.markers, |out, marker| out.text(marker));
        out.key("methods").empty_list();
        out.key("properties").list(&self.fields, |out, field| {
            out.object(|out| {
                out.key("name").text(field.name);
                out.key("type").text_or_null(field.of.as_deref());
                out.key("visibility").text("public");
                out.key("isStatic").boolean(false);
                out.key("isReadonly").boolean(field.read_only);
                if field.required {
                    out.key("isRequired").boolean(true);
                }
                if let Some(of) = field.copy_of {
                    out.key("ref").text(of);
                }
            });
        });
        out.key("isExported").boolean(true);
        out.key("line").whole(self.line.into());
        out.key("endLine").whole(self.end_line.into());
    }
}

/// Whether an entity can keep its data in a field of this name: it is none of those that tell a mapper what to do.
pub fn is_column(name: &str) -> bool {
    // port: src/extractors/entities/index.ts#ORM_NON_COLUMN_FIELDS@828b7b600403
    #[rustfmt::skip]
    const SETTINGS: [&str; 22] = [
        "fillable", "guarded", "casts", "hidden", "visible", "appends", "dates",
        "table", "primaryKey", "keyType", "incrementing", "timestamps", "connection",
        "with", "withCount", "touches", "dispatchesEvents", "observables", "perPage",
        "attributes", "dateFormat", "rememberTokenName",
    ];
    !SETTINGS.contains(&name)
}

/// A field of a class that stands for others: a record of the list `entityRelations`.
#[derive(Debug, PartialEq, Eq)]
pub struct Relation<'t> {
    pub from_entity: &'t str,
    pub from_field: &'t str,
    pub to_entity: &'t str,
    /// It holds several of them.
    pub many: bool,
    /// What the entities are declared with.
    pub orm: &'static str,
    pub said_by: SaidBy<'t>,
}

/// What a relation is read from, which decides whether its field is a column of the entity too.
#[derive(Debug, PartialEq, Eq)]
pub enum SaidBy<'t> {
    /// A schema, whose types are the entities (`extractEntityRelations` in TypeScript): the field stays.
    Schema,
    /// A mapper of classes (`entities` in a plugin): the field stands for the other entity and is no column, unless a
    /// relation of the entity has it for its key.
    Mapper { foreign_key: Option<&'t str> },
}

impl Record for Relation<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("fromEntity").text(self.from_entity);
        out.key("fromField").text(self.from_field);
        out.key("toEntity").text(self.to_entity);
        out.key("cardinality").text(if self.many { "one-to-many" } else { "many-to-one" });
        if let SaidBy::Mapper { foreign_key: Some(key) } = self.said_by {
            out.key("foreignKey").text(key);
        }
        out.key("orm").text(self.orm);
        out.key("confidence").text("EXTRACTED");
    }
}

/// A record of the list `dataSources`: a request that a file sends or a table that it reads or writes.
#[derive(Default)]
pub struct DataSource<'t> {
    pub kind: &'static str,
    pub name: Cow<'t, str>,
    pub target: Cow<'t, str>,
    /// The target is a routine of the database.
    pub routine: bool,
    /// `read` or `write`.
    pub access: Option<&'static str>,
    pub entity: Option<Cow<'t, str>>,
    /// It is read beside what the statement is about.
    pub joined: bool,
    pub line: u32,
    pub column: Option<u32>,
    /// The variable that holds the host of a request.
    pub base_env: Option<&'t str>,
}

impl Record for DataSource<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("kind").text(self.kind);
        out.key("name").text(&self.name);
        out.key("target").text(&self.target);
        if self.routine {
            out.key("routine").boolean(true);
        }
        if let Some(access) = self.access {
            out.key("access").text(access);
        }
        if let Some(entity) = &self.entity {
            out.key("entity").text(entity);
        }
        if self.joined {
            out.key("joined").boolean(true);
        }
        out.key("calls").empty_list();
        out.key("line").whole(self.line.into());
        if let Some(column) = self.column {
            out.key("column").whole(column.into());
        }
        if let Some(variable) = self.base_env {
            out.key("baseEnv").text(variable);
        }
    }
}

/// Whether a field with this name holds another entity and no key. `relations` are those of its own: the field of each and
/// the key that it names.
pub fn stands_for_another<'a>(name: &str, mut relations: impl Iterator<Item = (&'a str, Option<&'a str>)> + Clone) -> bool {
    relations.clone().any(|(field, _)| field == name) && !relations.any(|(_, key)| key == Some(name))
}

/// A type that is named at a line of the file.
pub struct TypeReference<'t> {
    pub raw: &'t str,
    pub name: &'t str,
    pub usage: &'static str,
    pub line: u32,
    /// What names it: a function, a class, a field of one.
    pub symbol: Cow<'t, str>,
    pub confidence: &'static str,
    pub class: Option<&'t str>,
}

impl TypeReference<'_> {
    /// Writes the reference as the next item of a list.
    pub fn write(&self, out: &mut Writer, path: &str) {
        out.item();
        out.object(|out| {
            out.key("rawType").text(self.raw);
            out.key("typeName").text(self.name);
            out.key("usageKind").text(self.usage);
            out.key("sourceFile").text(path);
            out.key("sourceLine").whole(self.line.into());
            out.key("sourceSymbol").text(&self.symbol);
            out.key("confidence").text(self.confidence);
            // A class can have an empty name: a schema has that of its file, and a file can be named `.yaml`.
            if let Some(class) = self.class.filter(|class| !class.is_empty()) {
                out.key("sourceClass").text(class);
            }
        });
    }
}

/// The lists that every analysis has, where they stand in it.
pub const LISTS: [&str; 8] = ["routes", "dataSources", "dataMutations", "subComponents", "interactiveElements", "templateTree", "events", "screens"];

/// What stands behind them where there is something in it. The texts of constants (`stringConstants`) are none of them, and
/// who gives `moduleValues` has taken every credential out of them first: nothing here does.
// port: src/core/regex-extractor.ts#extractWithRegex@75acc6731223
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
    /// The items of two lists that the functions stand in too.
    pub(crate) exports: Writer,
    pub(crate) type_references: Writer,
}

impl<'a> Facts<'a> {
    pub fn new(path: &'a str, in_test: bool, builtin_types: &'a [&'a str]) -> Facts<'a> {
        Facts { path, in_test, builtin_types, lists: Vec::new(), is_after: false, failed: None, exports: Writer::default(), type_references: Writer::default() }
    }

    /// The file cannot be read here, and why. TypeScript reads it then, or says what is wrong with it.
    pub fn fail(&mut self, why: &str) {
        self.failed = Some(why.to_string());
    }

    /// What is given from here on is what the language makes of its own analysis once that is there (`postExtract` in
    /// TypeScript). A list with records takes the place of the one before it, and one that no other language has stands behind
    /// all others. The exports stay. The
    /// classes are taken as they are, also when there are none.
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
    /// fields. The fields of an entity are its columns: one that is none is left out here, for every language: a setting of
    /// a mapper, and what stands for another entity (`SaidBy::Mapper`). A relation from such a field stays.
    // port: src/extractors/entities/index.ts#pruneRelationColumns@082c98d9ca85
    pub fn classes(&mut self, mut classes: Vec<Class>, relations: &[Relation]) {
        let of_class = by_class(relations);
        if self.is_after {
            self.take("classes");
            self.type_references = Writer::default();
        } else {
            for entity in classes.iter_mut().filter(|class| class.markers.contains(&"entity")) {
                let own = of_class.get(entity.name).map_or(&[][..], |own| own);
                let mapped = own.iter().filter_map(|relation| match relation.said_by {
                    SaidBy::Mapper { foreign_key } => Some((relation.from_field, foreign_key)),
                    SaidBy::Schema => None,
                });
                entity.fields.retain(|field| is_column(field.name) && !stands_for_another(field.name, mapped.clone()));
            }
            // port: src/extractors/plugins/shared/regex-base.ts#deriveExportsFromFnClasses@b2e56af745a9
            classes.iter().for_each(|class| write_export(&mut self.exports, class.name, "class", class.line));
        }
        self.put("classes", &classes);
        self.put("entityRelations", relations);
        // port: src/core/type-reference-extractor.ts#emitClassRefs@025b8f70b1f1
        for class in &classes {
            let own = of_class.get(class.name).map_or(&[][..], |own| own);
            if let Some(name) = class.extends {
                self.types(class, class.name.into(), "extends", name);
            }
            // port: src/core/typed-receivers.ts#declaredSupertypes@d3cc01fbd56d
            if !class.implements.is_empty() {
                let held: LookupSet<&str> = own.iter().map(|relation| relation.to_entity).collect();
                for name in class.implements.iter().filter(|name| !held.contains(bare_supertype_name(name))) {
                    self.types(class, class.name.into(), "implements", name);
                }
            }
            let field = |name: &str| format!("{}.{name}", class.name).into();
            for relation in own {
                self.types(class, field(relation.from_field), "field", relation.to_entity);
            }
            for (name, of) in class.fields.iter().filter_map(|field| Some((field.name, field.of.as_deref()?))) {
                self.types(class, field(name), "field", of);
            }
        }
    }

    // port: src/extractors/shared/type-parser.ts#emitTypeRefs@77e54a6065b6
    fn types(&mut self, class: &Class, symbol: Cow<str>, usage: &'static str, of: &str) {
        for named in type_names(of, self.builtin_types) {
            let reference = TypeReference {
                raw: named.raw,
                name: named.name,
                usage: if named.argument { "generic-arg" } else { usage },
                line: class.line,
                symbol: Cow::Borrowed(&*symbol),
                confidence: "EXTRACTED",
                class: Some(class.name),
            };
            reference.write(&mut self.type_references, self.path);
        }
    }

    /// Writes the lists where an analysis has them. Each is dropped once it stands there.
    pub fn write_lists(mut self, out: &mut Writer) {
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
    pub fn write_own_lists(self, out: &mut Writer) {
        self.lists.into_iter().for_each(|(key, list)| out.key(key).json(&list));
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

/// The relations by the class whose fields they are, each in the order in which they come.
fn by_class<'r, 't>(relations: &'r [Relation<'t>]) -> LookupMap<&'t str, Vec<&'r Relation<'t>>> {
    let mut of_class: LookupMap<&str, Vec<&Relation>> = LookupMap::new();
    for relation in relations {
        of_class.entry(relation.from_entity).or_default().push(relation);
    }
    of_class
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
