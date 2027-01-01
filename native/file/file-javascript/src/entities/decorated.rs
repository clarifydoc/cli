//! Classes that say with decorators what they hold: those of TypeORM, MikroORM, Lucid and sequelize-typescript.

use std::borrow::Cow;

use file_program::add_once;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupSet;
use model::trim;

use super::{Entities, Written};
use crate::records::{Class, EntityRelation, Property, Text};
use crate::shared::entities::{
    body_interior_of, column, core_type, decorated_members, entity, items, match_bracket, strip_line_comment, DecoratedMember, WrittenEntity,
};

/// How many tables stand on the two sides of a relation that a decorator declares.
///
// port: src/extractors/plugins/javascript/entities.ts#DECORATOR_CARDINALITY@ef25d6df2967
fn cardinality(decorator: &str) -> Option<&'static str> {
    Some(match decorator {
        "OneToMany" | "Collection" | "HasMany" | "hasMany" | "hasManyThrough" => "one-to-many",
        "ManyToOne" | "BelongsTo" | "belongsTo" | "ForeignKeyColumn" => "many-to-one",
        "OneToOne" | "HasOne" | "hasOne" => "one-to-one",
        "ManyToMany" | "BelongsToMany" | "manyToMany" => "many-to-many",
        _ => return None,
    })
}

/// Whether the member under a decorator of a relation is the key itself.
///
// port: src/extractors/plugins/javascript/entities.ts#KEY_COLUMN_RELATIONS@08cda841e7a7
fn is_key_column(decorator: &str) -> bool {
    decorator == "ForeignKeyColumn"
}

// port: src/extractors/plugins/javascript/entities.ts#COLUMN_DECORATORS@014d925aa822
fn is_column_decorator(decorator: &str) -> bool {
    js_regex!(
        r"^@(column(?:\.\w+)?|Column|PrimaryGeneratedColumn|PrimaryColumn|ObjectIdColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|Property|Enum|Embedded|RelationId|PrimaryKey|ForeignKey)\b"
    )
    .test(trim(decorator))
}

/// A field of a class as written.
struct Field<'d> {
    name: &'d str,
    of: Option<Cow<'d, str>>,
    /// `?` or `!` behind its name.
    marker: &'d str,
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.extractDecoratorEntities@ad9a25492c06
pub fn extract<'t>(file: &Written<'_, 't>, found: &mut Entities<'t>) {
    let orm = orm_of(file);
    let classes = &file.analysis.classes;
    let known: LookupSet<&str> = classes.iter().map(|class| &*class.name).collect();
    for class in classes {
        let body = body_interior_of(file.lines, class);
        if !is_entity(file, class, &body) {
            continue;
        }
        let mut table = Table { class, orm: &orm, known: &known, properties: Vec::new(), targets: Vec::new() };
        for member in decorated_members(&body) {
            found.relations.extend(table.read(&member));
        }
        let Table { properties, targets, .. } = table;
        found.entities.push(entity(WrittenEntity {
            name: class.name.clone(),
            orm: orm.clone(),
            properties,
            implements: targets,
            extends: class.extends.clone(),
            line: class.line,
            end_line: Some(class.end_line),
            table_name: table_name(class, &orm, &body),
        }));
    }
}

/// The table in the database that a class names: in its decorator, or for Lucid in a static member.
fn table_name<'t>(class: &Class, orm: &str, body: &str) -> Option<Text<'t>> {
    let of_member = || js_regex!(r#"\bstatic\s+table\s*=\s*["'`]([^"'`]+)["'`]"#).first_group(body);
    let named = js_regex!(r#"^@?(?:Entity|Table)\s*\(\s*(?:["'`]([^"'`]+)["'`]|\{[^}]*?\b(?:name|tableName)\s*:\s*["'`]([^"'`]+)["'`])"#);
    let of_decorator = || class.decorators.iter().find_map(|decorator| named.exec(&**decorator, 0)?.first_of(1..=2));
    let name = if orm == "lucid" { of_member() } else { None };
    name.or_else(of_decorator).map(|name| name.to_string().into())
}

/// A table while its members are read.
struct Table<'a, 't> {
    class: &'a Class<'t>,
    orm: &'a Text<'t>,
    known: &'a LookupSet<&'a str>,
    properties: Vec<Property<'t>>,
    targets: Vec<Text<'t>>,
}

impl<'t> Table<'_, 't> {
    /// Takes over the column that a member is. One that stands for another table is a relation.
    ///
    // port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.processDecoratedMember@f2055f65579c
    fn read(&mut self, member: &DecoratedMember) -> Option<EntityRelation<'t>> {
        let decorators = &member.decorators;
        let field = field_declaration(&member.declaration);
        let relation = decorators.iter().find_map(|decorator| {
            let name = decorator_name(decorator)?;
            Some((decorator, name, cardinality(name)?))
        });
        let Some((decorator, name, cardinality)) = relation else {
            if let Some(field) = field.filter(|_| decorators.iter().any(|decorator| is_column_decorator(decorator))) {
                self.properties.push(column_of(&field, decorators));
            }
            return None;
        };
        let is_key = is_key_column(name);
        let relation = self.relation(decorators, decorator, field.as_ref(), is_key).map(|relation| EntityRelation { cardinality, ..relation });
        if let Some(field) = field.filter(|_| is_key) {
            self.properties.push(column(field.name.to_string().into(), field.type_name()));
        }
        relation
    }

    fn relation(&mut self, decorators: &[String], decorator: &str, field: Option<&Field>, is_key: bool) -> Option<EntityRelation<'t>> {
        let target = relation_target(decorator);
        let confidence = if target.is_some() { "EXTRACTED" } else { "INFERRED" };
        let to_entity = target.or_else(|| field.and_then(|field| self.entity_type(field)))?;
        add_once(&mut self.targets, to_entity.clone());
        let name = field.map(|field| Text::from(field.name.to_string()));
        Some(EntityRelation {
            from_entity: self.class.name.clone(),
            from_line: Some(self.class.line),
            from_field: name.clone().unwrap_or_else(|| lc_first(&to_entity)),
            to_entity,
            foreign_key: Some(if is_key { name } else { named_by(decorators, "JoinColumn") }),
            inverse_field: Some(inverse_field(decorator)),
            join_table: Some(named_by(decorators, "JoinTable")),
            optional: Some(field.is_some_and(Field::is_optional)),
            orm: Some(self.orm.clone()),
            confidence: Some(confidence),
            ..EntityRelation::default()
        })
    }

    /// The type of a field, where it is one that can be a table.
    ///
    // port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.looksLikeEntityType@8b728ac31415
    fn entity_type(&self, field: &Field) -> Option<Text<'t>> {
        let core = core_type(field.of.as_deref())?;
        let is_entity = self.known.contains(&*core) || js_regex!(r"^[A-Z][A-Za-z0-9_$]*$").test(&*core) && !is_primitive_type(&core);
        is_entity.then_some(core)
    }
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.isPrimitiveType@6e8c69a1ecbe
fn is_primitive_type(name: &str) -> bool {
    js_regex!(r"^(String|Number|Boolean|Date|Object|Array|Buffer|Symbol|BigInt|Function|Map|Set|Promise|Any|Unknown|Void|Null|Undefined)$").test(name)
}

/// The column that a field is: with the type that its decorator says or else its own, and the name in the database where that
/// is another one.
fn column_of<'t>(field: &Field, decorators: &[String]) -> Property<'t> {
    let of = column_db_type(decorators).or_else(|| field.type_name());
    let is_named = decorators.iter().filter(|decorator| is_column_decorator(decorator));
    let physical = is_named.filter_map(|decorator| option_name(decorator_args(decorator)?)).next();
    Property { column: physical.filter(|physical| *physical != field.name), ..column(field.name.to_string().into(), of) }
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.decoratorName@64c3dabd9f2d
fn decorator_name(decorator: &str) -> Option<&str> {
    js_regex!(r"^@\s*([A-Za-z_$][\w$]*)").first_group(trim(decorator))
}

/// The table that the first argument of a decorator names: `() => Player`, `(of) => Player` or `"Player"`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.relationTarget@0f536969199a
fn relation_target<'t>(decorator: &str) -> Option<Text<'t>> {
    let first = trim(items(decorator_args(decorator)?).first()?);
    let arrow = js_regex!(r"=>\s*([A-Za-z_$][\w$.]*(?:\s*\[\s*\])?)").first_group(first);
    let quoted = || js_regex!(r#"^["'`]([A-Za-z_$][\w$.]*)["'`]$"#).first_group(first);
    core_type(arrow.or_else(quoted))
}

/// The field on the other side, which the second argument names: `(club) => club.players`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.inverseField@4f53c1434e07
fn inverse_field<'t>(decorator: &str) -> Option<Text<'t>> {
    let parts = items(decorator_args(decorator)?);
    let field = js_regex!(r"=>\s*[A-Za-z_$][\w$]*\s*\.\s*([A-Za-z_$][\w$]*)").first_group(trim(parts.get(1)?))?;
    Some(field.to_string().into())
}

/// What the decorator of a column or a table to join by names it.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.joinColumnName@c7799dc4d046
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.joinTableName@91309dd478f4
fn named_by<'t>(decorators: &[String], decorator: &str) -> Option<Text<'t>> {
    // The patterns `^@\s*JoinColumn\b` and `^@\s*JoinTable\b`.
    let is_it = |written: &&String| {
        let name = trim(written).strip_prefix('@').and_then(|name| model::trim_start(name).strip_prefix(decorator));
        name.is_some_and(|behind| !behind.bytes().next().is_some_and(model::is_word_byte))
    };
    decorators.iter().filter(is_it).find_map(|written| option_name(decorator_args(written)?))
}

/// The type in the database that a decorator says: `@Column("varchar")`, `@Column({ type: "varchar", length: 100 })`.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.columnDbType@cbac87fa9ef7
fn column_db_type<'t>(decorators: &[String]) -> Option<Text<'t>> {
    let of_column = js_regex!(r"^@\s*(Column|Property)\b");
    let parts = items(decorator_args(decorators.iter().find(|decorator| of_column.test(trim(decorator)))?)?);
    let first = trim(parts.first()?);
    if let Some(positional) = js_regex!(r#"^["'`]([A-Za-z0-9_]+)["'`]$"#).first_group(first) {
        return Some(positional.to_string().into());
    }
    let of = js_regex!(r#"\btype\s*:\s*["'`]([A-Za-z0-9_]+)["'`]"#).first_group(first)?;
    Some(match js_regex!(r"\blength\s*:\s*(\d+)").first_group(first) {
        Some(length) => format!("{of}({length})").into(),
        None => of.to_string().into(),
    })
}

// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.optionName@a082b58bb814
fn option_name<'t>(args: &str) -> Option<Text<'t>> {
    js_regex!(r#"\b(?:name|columnName)\s*:\s*["'`]([^"'`]+)["'`]"#).first_group(args).map(|name| name.to_string().into())
}

/// What stands between the brackets of a decorator.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.decoratorArgs@1fa18d6bced3
fn decorator_args(decorator: &str) -> Option<&str> {
    let open = decorator.find('(')?;
    Some(&decorator[open + 1..match_bracket(decorator, open)?])
}

/// The field that a member declares. A method is none.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.parseFieldDeclaration@d9aed258eb3e
fn field_declaration(declaration: &str) -> Option<Field<'_>> {
    let declaration = trim(declaration);
    let typed = js_regex!(r"^(?:public\s+|private\s+|protected\s+|readonly\s+|static\s+|declare\s+)*([A-Za-z_$][\w$]*)\s*([!?]?)\s*:\s*([^;=]+?)\s*(?:[;=]|$)");
    let Some(found) = typed.exec(declaration, 0) else {
        let found = js_regex!(r"^([A-Za-z_$][\w$]*)\s*([!?]?)\s*[=;]").exec(declaration, 0)?;
        return Some(Field { name: found.get(1)?, of: None, marker: found.get(2)? });
    };
    if js_regex!(r"^[A-Za-z_$][\w$]*\s*\(").test(declaration) {
        return None;
    }
    Some(Field { name: found.get(1)?, of: clean_type(found.get(3)?), marker: found.get(2)? })
}

/// A type on one line.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.cleanType@0bd0f2640637
fn clean_type(written: &str) -> Option<Cow<'_, str>> {
    let of = js_regex!(r"\s+", "g").replace(trim(written), " ");
    (!of.is_empty()).then_some(of.into())
}

impl Field<'_> {
    /// Whether it can be missing: `?` behind its name, or `null` as one of its types.
    ///
    // port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.isOptional@6e9abfcd535f
    fn is_optional(&self) -> bool {
        self.marker == "?" || self.of.as_deref().is_some_and(|of| js_regex!(r"\|\s*(null|undefined)\b", "i").test(of))
    }

    /// The type itself, without a list or a promise around it. One that has no name is taken as written.
    fn type_name<'t>(&self) -> Option<Text<'t>> {
        core_type(self.of.as_deref()).or_else(|| self.of.as_deref().map(|of| of.to_string().into()))
    }
}

/// The mapper that the decorators of a file are of, by what it imports.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.decoratorOrm@d673e59b13f7
fn orm_of<'t>(file: &Written<'_, 't>) -> Text<'t> {
    let imports = &file.analysis.imports;
    let mappers = [("@adonisjs/lucid", "lucid"), ("mikro-orm", "mikro-orm"), ("typeorm", "typeorm"), ("sequelize-typescript", "sequelize")];
    if let Some((_, orm)) = mappers.iter().find(|(package, _)| imports.iter().any(|import| import.source.contains(package))) {
        return (*orm).into();
    }
    // A package with decorators of its own is named by itself.
    let of_table = imports.iter().find(|import| import.specifiers.iter().any(|name| name == "Table") && !import.source.starts_with('.'));
    match of_table.map(|import| &*import.source) {
        None | Some("") => "typeorm".into(),
        Some(package) => package.strip_prefix('@').unwrap_or(package).rsplit('/').next().unwrap_or_default().to_string().into(),
    }
}

/// Whether a class is a table: by its decorator, by the base that it has, or by the decorators of its members.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.isEntityClass@70bb9a2f52f6
fn is_entity(file: &Written, class: &Class, body: &str) -> bool {
    let decorators = &class.decorators;
    let is_named = |decorator: &Text| js_regex!(r"^(entity|embeddable)$", "i").test(trim(&js_regex!(r"\(.*$", "s").replace(&**decorator, "")));
    if decorators.iter().any(is_named) || is_lucid_model(file, class) {
        return true;
    }
    let is_table = decorators.iter().any(|decorator| js_regex!(r"^@?Table\b").test(trim(decorator)));
    let has_column = |line: &str| js_regex!(r"@(?:Column|PrimaryGeneratedColumn|PrimaryKey|PrimaryColumn)\b").test(line);
    if is_table && body.split('\n').any(has_column) || decorators.iter().any(|decorator| js_regex!(r"@?\s*(Entity|Embeddable)\b").test(&**decorator)) {
        return true;
    }
    find_class_decl(file, class).is_some_and(|row| is_under_decorator(file, row))
}

/// A class that is built on the base of Lucid, or on that base with more mixed in.
fn is_lucid_model(file: &Written, class: &Class) -> bool {
    let has_base = |extends: &str| js_regex!(r"\bBaseModel\b|\bcompose\s*\(").test(extends);
    class.extends.as_deref().is_some_and(has_base)
        && file.analysis.imports.iter().any(|import| import.source.starts_with("@adonisjs/lucid") && import.specifiers.iter().any(|name| name == "BaseModel"))
}

/// Whether the decorator of a table stands in the lines right above a row.
fn is_under_decorator(file: &Written, row: usize) -> bool {
    for line in file.lines[row.saturating_sub(12)..row].iter().rev() {
        let line = strip_line_comment(line);
        let line = trim(&line);
        if js_regex!(r"@\s*(Entity|Embeddable)\b").test(line) {
            return true;
        }
        // The last lines of a decorator look like that too.
        let is_of_decorator =
            line.is_empty() || line.starts_with('@') || js_regex!(r"^[A-Za-z_$][\w$]*\s*[:,)]").test(line) || js_regex!(r"^[)\]}]").test(line);
        if !is_of_decorator {
            return false;
        }
    }
    false
}

/// The row in which `class <name>` stands: near the line of the class, or else the first one in the file.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.findClassDecl@d361412ce097
fn find_class_decl(file: &Written, class: &Class) -> Option<usize> {
    let declares = dynamic(&format!(r"\bclass\s+{}\b", escape(&class.name)), "").ok()?;
    let start = (class.line as usize).saturating_sub(1).min(file.lines.len());
    let near = file.lines[start..].iter().take(3).position(|line| declares.test(&**line)).map(|at| start + at);
    near.or_else(|| file.lines.iter().position(|line| declares.test(&**line)))
}

/// A name with a small first letter.
///
// port: src/extractors/plugins/javascript/entities.ts#JavaScriptEntityExtractor.lcFirst@f8d9eca643c0
pub fn lc_first<'t>(name: &str) -> Text<'t> {
    let mut letters = name.chars();
    letters.next().map_or_else(String::new, |first| first.to_lowercase().chain(letters).collect()).into()
}
