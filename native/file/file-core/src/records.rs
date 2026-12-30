//! What a language reads besides functions and imports. The types are its own: a record writes itself, and [`Facts`] puts
//! the lists where the analysis has them and works out what follows from them.

use std::borrow::Cow;

use lookup::LookupMap;
use model::{Kind, Writer};

use crate::type_names::type_names;

/// A fact of a list of the analysis: one object.
pub trait Record {
    /// Writes its keys, in the order in which the TypeScript sets them.
    fn write(&self, out: &mut Writer);
}

/// A record of the list `classes`. What a class takes over from others, its methods and its type parameters are not asked
/// for: no language that is read so far has any.
pub struct Class<'t> {
    pub name: &'t str,
    /// What it is: `entity` for one whose fields hold data.
    pub markers: &'static [&'static str],
    pub fields: Vec<Field<'t>>,
    /// From 1, both of them.
    pub line: u32,
    pub end_line: u32,
}

/// A field of a class.
pub struct Field<'t> {
    pub name: &'t str,
    /// Its type as it is written.
    pub of: &'t str,
    /// It is never without a value.
    pub required: bool,
}

impl Record for Class<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("extends").null();
        out.key("implements").list([(); 0], |_, ()| ());
        out.key("decorators").list([(); 0], |_, ()| ());
        out.key("markers").list(self.markers, |out, marker| out.text(marker));
        out.key("methods").list([(); 0], |_, ()| ());
        out.key("properties").list(&self.fields, |out, field| {
            out.open(Kind::Object);
            out.key("name").text(field.name);
            out.key("type").text(field.of);
            out.key("visibility").text("public");
            out.key("isStatic").boolean(false);
            out.key("isReadonly").boolean(false);
            if field.required {
                out.key("isRequired").boolean(true);
            }
            out.close(Kind::Object);
        });
        out.key("isExported").boolean(true);
        out.key("line").whole(self.line.into());
        out.key("endLine").whole(self.end_line.into());
    }
}

/// Whether an entity can keep its data in a field of this name: it is none of those that tell a mapper what to do.
fn is_column(name: &str) -> bool {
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

/// Whether a field with this name holds another entity, by the relations of its own, and no key.
fn stands_for_another(name: &str, own: &[&Relation]) -> bool {
    let mapped = || {
        own.iter().filter_map(|relation| match relation.said_by {
            SaidBy::Mapper { foreign_key } => Some((relation.from_field, foreign_key)),
            SaidBy::Schema => None,
        })
    };
    mapped().any(|(field, _)| field == name) && !mapped().any(|(_, key)| key == Some(name))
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
        out.open(Kind::Object);
        out.key("rawType").text(self.raw);
        out.key("typeName").text(self.name);
        out.key("usageKind").text(self.usage);
        out.key("sourceFile").text(path);
        out.key("sourceLine").whole(self.line.into());
        out.key("sourceSymbol").text(&self.symbol);
        out.key("confidence").text(self.confidence);
        if let Some(class) = self.class {
            out.key("sourceClass").text(class);
        }
        out.close(Kind::Object);
    }
}

/// The lists that every analysis has, where they stand in it.
pub const LISTS: [&str; 9] = ["classes", "routes", "dataSources", "dataMutations", "subComponents", "interactiveElements", "templateTree", "events", "screens"];

/// The lists that stand behind them where there is something in one. The texts of constants (`stringConstants`,
/// `moduleValues`) are none of them: a credential has to be taken out of those first, which nothing here does.
// port: src/core/regex-extractor.ts#extractWithRegex@75acc6731223
pub const FURTHER_LISTS: [&str; 34] = [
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
    "messageHandlers",
    "channelBindings",
    "entryPoints",
    "httpClientRegistrations",
    "httpClientRebases",
    "pathArgCalls",
    "configKeyReads",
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
    /// The items of two lists that the functions stand in too.
    pub(crate) exports: Writer,
    pub(crate) type_references: Writer,
}

impl<'a> Facts<'a> {
    pub(crate) fn new(path: &'a str, in_test: bool, builtin_types: &'a [&'a str]) -> Facts<'a> {
        Facts { path, in_test, builtin_types, lists: Vec::new(), exports: Writer::default(), type_references: Writer::default() }
    }

    /// Gives the list `key` its records; those of `classes` go through [`Facts::classes`]. Nothing serves a
    /// route of a test, so there are none in a file of test code.
    pub fn list<R: Record>(&mut self, key: &'static str, records: &[R]) {
        assert!(key != "classes", "classes are given with `Facts::classes`");
        self.put(key, records);
    }

    fn put<R: Record>(&mut self, key: &'static str, records: &[R]) {
        assert!(LISTS.contains(&key) || FURTHER_LISTS.contains(&key), "{key} is no list of an analysis");
        assert!(self.of(key).is_none(), "{key} has its records");
        if records.is_empty() || (self.in_test && key == "routes") {
            return;
        }
        let mut out = Writer::default();
        out.list(records, |out, record| {
            out.open(Kind::Object);
            record.write(out);
            out.close(Kind::Object);
        });
        self.lists.push((key, out.finish()));
    }

    /// Gives the classes and what their fields stand for. Each class is an export of the file, and names the types of its
    /// fields. The fields of an entity are its columns: one that is none is left out here, for every language: a setting of
    /// a mapper, and what stands for another entity (`SaidBy::Mapper`). A relation from such a field stays.
    // port: src/extractors/entities/index.ts#pruneRelationColumns@082c98d9ca85
    // port: src/extractors/plugins/shared/regex-base.ts#deriveExportsFromFnClasses@b2e56af745a9
    // port: src/core/type-reference-extractor.ts#emitClassRefs@025b8f70b1f1
    pub fn classes(&mut self, mut classes: Vec<Class>, relations: &[Relation]) {
        let mut of_class: LookupMap<&str, Vec<&Relation>> = LookupMap::new();
        for relation in relations {
            of_class.entry(relation.from_entity).or_default().push(relation);
        }
        for entity in classes.iter_mut().filter(|class| class.markers.contains(&"entity")) {
            let own = of_class.get(entity.name).map_or(&[][..], |own| own);
            entity.fields.retain(|field| is_column(field.name) && !stands_for_another(field.name, own));
        }
        self.put("classes", &classes);
        self.put("entityRelations", relations);
        for class in &classes {
            write_export(&mut self.exports, class.name, "class", class.line);
            for relation in of_class.get(class.name).into_iter().flatten() {
                self.field_type(class, relation.from_field, relation.to_entity);
            }
            for field in &class.fields {
                self.field_type(class, field.name, field.of);
            }
        }
    }

    // port: src/extractors/shared/type-parser.ts#emitTypeRefs@77e54a6065b6
    fn field_type(&mut self, class: &Class, field: &str, of: &str) {
        for named in type_names(of, self.builtin_types) {
            let reference = TypeReference {
                raw: named.raw,
                name: named.name,
                usage: if named.argument { "generic-arg" } else { "field" },
                line: class.line,
                symbol: format!("{}.{field}", class.name).into(),
                confidence: "EXTRACTED",
                class: Some(class.name),
            };
            reference.write(&mut self.type_references, self.path);
        }
    }

    /// The JSON of a list that was given records.
    pub(crate) fn of(&self, key: &str) -> Option<&str> {
        self.lists.iter().find(|list| list.0 == key).map(|list| &*list.1)
    }
}

/// Writes an export as the next item of a list.
pub fn write_export(out: &mut Writer, name: &str, kind: &str, line: u32) {
    out.item();
    out.open(Kind::Object);
    out.key("name").text(name);
    out.key("kind").text(kind);
    out.key("line").whole(line.into());
    out.close(Kind::Object);
}
