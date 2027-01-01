//! Types that are written as a schema: with zod, joi, yup or TypeBox, and those that drizzle-zod makes of a table.
//!
//! A schema that a name is given to is a class. An object inside of it is one of its own, named for the field that holds it.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::trim;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{Class, Property, Text};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

/// The names that a library's builder has in a file.
type Builders<'t> = LookupSet<&'t str>;

/// A call in a chain: its name and what it is given.
struct Step<'t> {
    name: &'t str,
    args: Vec<Node<'t>>,
}

impl<'t> Step<'t> {
    fn of(name: &'t str, call: Node<'t>) -> Self {
        Step { name, args: arguments(call).collect() }
    }

    fn first_arg(&self) -> Option<Node<'t>> {
        self.args.first().copied()
    }

    fn is_one_of(&self, names: &[&str]) -> bool {
        names.contains(&self.name)
    }
}

/// How a library writes its schemas.
#[derive(Clone, Copy, PartialEq)]
enum Dialect {
    Zod,
    Joi,
    Yup,
    Typebox,
}

impl Dialect {
    fn marker(self) -> &'static str {
        match self {
            Dialect::Zod => "zod-schema",
            Dialect::Joi => "joi-schema",
            Dialect::Yup => "yup-schema",
            Dialect::Typebox => "typebox-schema",
        }
    }

    /// The calls that make a schema of a named one and more fields.
    fn extending(self) -> &'static [&'static str] {
        match self {
            Dialect::Zod => &["extend"],
            Dialect::Joi => &["keys", "append"],
            Dialect::Yup => &["shape", "concat"],
            Dialect::Typebox => &[],
        }
    }
}

/// What a field of a schema holds.
struct Field<'t> {
    of: Text<'t>,
    optional: bool,
}

impl<'t> Field<'t> {
    fn needed(of: impl Into<Text<'t>>) -> Self {
        Field { of: of.into(), optional: false }
    }

    fn unknown() -> Self {
        Field::needed("unknown")
    }

    fn property(self, name: Text<'t>) -> Property<'t> {
        Property { is_required: (!self.optional).then_some(true), ..public_property(name, self.of) }
    }
}

fn public_property<'t>(name: Text<'t>, of: Text<'t>) -> Property<'t> {
    Property { name, of: Some(of), visibility: Some("public"), ..Property::default() }
}

/// The names in the braces of an import, each with the one it has in the file.
fn imported_names(braces: &str) -> impl Iterator<Item = (&str, &str)> {
    braces.split(',').map(|part| {
        let mut names = js_regex!(r"\s+as\s+").split(trim(part), None).into_iter().flatten();
        let name = names.next().unwrap_or_default();
        (name, names.next().unwrap_or(name))
    })
}

fn named<'a>(braces: Option<&'a str>, wanted: &'static str) -> impl Iterator<Item = &'a str> {
    braces.into_iter().flat_map(imported_names).filter(move |(name, _)| *name == wanted).map(|(_, local)| local)
}

// port: src/extractors/plugins/javascript/zod-schemas.ts#zodNamespaces@7b5a3b93dd32
fn zod_names(text: &str) -> Builders<'_> {
    let imports = js_regex!(r#"import\s+(?:\{\s*([^}]*)\}|\*\s+as\s+(\w+)|(\w+))\s+from\s+['"]zod(?:\/v\d)?['"]"#, "g");
    imports.match_all(text).flat_map(|found| named(found.get(1), "z").chain(found.first_of(2..=3))).collect()
}

// port: src/extractors/plugins/javascript/zod-schemas.ts#yupNamespaces@5f2a318cef25
fn yup_names(text: &str) -> Builders<'_> {
    let imports = js_regex!(r#"import\s+(?:\*\s+as\s+(\w+)|(\w+))\s+from\s+['"]yup['"]|\b(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"]yup['"]\s*\)"#, "g");
    imports.match_all(text).filter_map(|found| found.first_of(1..=3)).collect()
}

// port: src/extractors/plugins/javascript/zod-schemas.ts#typeboxNamespaces@85670462504e
fn typebox_names(text: &str) -> Builders<'_> {
    let imports = js_regex!(r#"import\s+\{\s*([^}]*)\}\s+from\s+['"](?:@sinclair\/typebox|typebox)['"]"#, "g");
    imports.match_all(text).flat_map(|found| named(found.get(1), "Type")).collect()
}

/// Celebrate hands joi on under its name, and only under that.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#joiNamespaces@7a65b7845a81
fn joi_names(text: &str) -> Builders<'_> {
    let imports = js_regex!(
        r#"import\s+(?:\{\s*([^}]*)\}|\*\s+as\s+(\w+)|(\w+))\s+from\s+['"](?:joi|@hapi\/joi|celebrate)['"]|\b(?:const|let|var)\s+(\w+)\s*=\s*require\(\s*['"](?:joi|@hapi\/joi)['"]\s*\)"#,
        "g"
    );
    let names = imports.match_all(text).flat_map(|found| {
        let of_module = if found.as_str().contains("celebrate") { found.get(4) } else { found.first_of(2..=4) };
        named(found.get(1), "Joi").chain(of_module)
    });
    names.collect()
}

/// The functions that make a schema of a table, by their names in the file, and what each schema is for.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#drizzleFactories@5582b1bad514
fn drizzle_factories(text: &str) -> LookupMap<&str, Purpose> {
    let imports = js_regex!(r#"import\s+\{\s*([^}]*)\}\s+from\s+['"](?:drizzle-zod|drizzle-orm\/zod)['"]"#, "g");
    let names = imports.match_all(text).flat_map(|found| found.get(1)).flat_map(imported_names);
    let mut all = LookupMap::new();
    for (name, local) in names {
        if let Some(purpose) = Purpose::of(name) {
            all.insert(trim(local), purpose);
        }
    }
    all
}

fn arguments<'t>(call: Node<'t>) -> impl Iterator<Item = Node<'t>> {
    call.child(fields().arguments).into_iter().flat_map(Node::named_children)
}

/// The function of a call that is a member of something.
fn called_member(call: Node<'_>) -> Option<Node<'_>> {
    call.child_of(fields().function, kinds().member_expression)
}

fn property_name(member: Node<'_>) -> &str {
    member.text_of(fields().property).unwrap_or_default()
}

/// The calls of a chain on a builder, the one on the builder itself first: `z.string().email()` has `string` and `email`.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#chainOf@ff50b5d9e429
fn chain_of<'t>(node: Node<'t>, builders: &Builders) -> Option<Vec<Step<'t>>> {
    let mut steps = Vec::new();
    let mut node = node;
    while node.is(kinds().call_expression) {
        let member = called_member(node)?;
        steps.push(Step::of(property_name(member), node));
        let object = member.child(fields().object)?;
        if object.is(kinds().identifier) && builders.contains(object.text()) {
            steps.reverse();
            return Some(steps);
        }
        node = object;
    }
    None
}

/// A value as TypeScript writes its type.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#literalOf@25eb29d3df4b
fn literal_of(value: Node<'_>) -> Option<Text<'_>> {
    if value.is(kinds().string) {
        return Some(quoted(value));
    }
    value.is_one_of(&[kinds().number, kinds().true_word, kinds().false_word]).then(|| value.text().into())
}

fn quoted(string: Node<'_>) -> Text<'_> {
    format!("'{}'", strip_quotes(string.text())).into()
}

/// The key of a pair, without the quotes of a string.
fn plain_key(key: Node<'_>) -> &str {
    if key.is(kinds().string) {
        strip_quotes(key.text())
    } else {
        key.text()
    }
}

/// The keys and values of an object's pairs.
fn entries<'t>(object: Node<'t>) -> impl Iterator<Item = (Node<'t>, Node<'t>)> {
    let pairs = object.named_children().filter(|child| child.is(kinds().pair));
    pairs.filter_map(|pair| Some((pair.child(fields().key)?, pair.child(fields().value)?)))
}

fn union(types: Vec<Text>) -> Option<String> {
    (!types.is_empty()).then(|| types.join(" | "))
}

/// Reads the schemas of one library, and keeps the classes in the order in which they are done: an inner one before the one
/// around it.
struct Reader<'n, 't> {
    builders: &'n Builders<'t>,
    dialect: Dialect,
    classes: Vec<Class<'t>>,
}

impl<'n, 't> Reader<'n, 't> {
    // port: src/extractors/plugins/javascript/zod-schemas.ts#ZodReader.constructor@e1e2e127ddcd
    fn new(builders: &'n Builders<'t>, dialect: Dialect) -> Self {
        Reader { builders, dialect, classes: Vec::new() }
    }

    /// What a schema stands for. An object in it is named `owner`.
    ///
    // port: src/extractors/plugins/javascript/zod-schemas.ts#ZodReader.field@69089d373898
    fn field(&mut self, node: Node<'t>, owner: &str) -> Field<'t> {
        let Some(mut steps) = (!node.is(kinds().identifier)).then(|| chain_of(node, self.builders)).flatten() else {
            return named_schema(node);
        };
        let rest = steps.split_off(1);
        let Some(head) = steps.first() else { return Field::unknown() };
        match self.dialect {
            Dialect::Joi | Dialect::Yup => return self.joi_field(head, &rest, owner),
            Dialect::Typebox => return self.typebox_field(head, owner),
            Dialect::Zod => {}
        }
        let has = |names: &[&str]| rest.iter().any(|step| step.is_one_of(names));
        let mut of = self.zod_type(head, owner);
        if has(&["array"]) {
            of = format!("{of}[]").into();
        }
        if has(&["nullable", "nullish"]) {
            of = format!("{of} | null").into();
        }
        Field { of, optional: has(&["optional", "nullish", "default"]) }
    }

    fn type_of(&mut self, node: Option<Node<'t>>, owner: &str) -> Text<'t> {
        node.map_or(Text::Borrowed("unknown"), |node| self.field(node, owner).of)
    }

    /// The type of an object is the class that is made of it.
    fn object_type(&mut self, object: Option<Node<'t>>, owner: &str) -> Option<Text<'t>> {
        let object = object.filter(|object| object.is(kinds().object))?;
        self.object_class(owner.to_string().into(), object, None, None);
        Some(owner.to_string().into())
    }

    /// TypeBox. A field is needed unless `Optional` stands around it.
    ///
    // port: src/extractors/plugins/javascript/zod-schemas.ts#ZodReader.typeboxField@c614c0f92603
    fn typebox_field(&mut self, head: &Step<'t>, owner: &str) -> Field<'t> {
        let first = head.first_arg();
        Field::needed(match head.name {
            "Optional" => return Field { of: self.type_of(first, owner), optional: true },
            "String" => "string".into(),
            "Number" | "Integer" | "BigInt" => "number".into(),
            "Boolean" => "boolean".into(),
            "Date" => "Date".into(),
            "Null" => "null".into(),
            "Literal" => first.and_then(literal_of).unwrap_or("unknown".into()),
            "Array" => format!("{}[]", self.type_of(first, owner)).into(),
            "Union" => {
                let parts = first.filter(|list| list.is(kinds().array)).into_iter().flat_map(Node::named_children);
                let parts = parts.map(|part| self.field(part, owner).of).collect();
                union(parts).map_or("unknown".into(), Text::Owned)
            }
            "Record" => format!("Record<string, {}>", self.type_of(head.args.last().copied(), owner)).into(),
            "Object" => self.object_type(first, owner).unwrap_or("unknown".into()),
            _ => "unknown".into(),
        })
    }

    /// Joi and yup. A field can be left out unless it is said to be needed.
    ///
    // port: src/extractors/plugins/javascript/zod-schemas.ts#ZodReader.joiField@f0e966665bc4
    fn joi_field(&mut self, head: &Step<'t>, rest: &[Step<'t>], owner: &str) -> Field<'t> {
        let first_of = |name: &str| rest.iter().find(|step| step.name == name);
        let mut allowed: Vec<Text> = std::iter::once(head)
            .chain(rest)
            .filter(|step| step.is_one_of(&["valid", "only", "equal"]))
            .flat_map(|step| step.args.iter().filter_map(|arg| literal_of(*arg)))
            .collect();
        let lists = rest.iter().filter(|step| step.name == "oneOf").filter_map(Step::first_arg).filter(|list| list.is(kinds().array));
        allowed.extend(lists.flat_map(Node::named_children).filter_map(literal_of));
        let mut of: Text = if let Some(values) = union(allowed) {
            values.into()
        } else if head.name == "array" {
            let items = first_of("items").or_else(|| first_of("of")).and_then(Step::first_arg).or(head.first_arg());
            format!("{}[]", self.type_of(items, owner)).into()
        } else if head.name == "object" {
            let own = head.first_arg().filter(|arg| arg.is(kinds().object));
            let object = own.or_else(|| rest.iter().find(|step| step.is_one_of(&["keys", "shape"])).and_then(Step::first_arg));
            self.object_type(object, owner).unwrap_or("Record<string, unknown>".into())
        } else {
            match head.name {
                "string" | "binary" => "string",
                "number" => "number",
                "boolean" | "bool" => "boolean",
                "date" => "Date",
                _ => "unknown",
            }
            .into()
        };
        let allows_null = |step: &Step| step.name == "allow" && step.args.iter().any(|arg| arg.is(kinds().null));
        if rest.iter().any(|step| step.name == "nullable" || allows_null(step)) {
            of = format!("{of} | null").into();
        }
        Field { of, optional: !rest.iter().any(|step| step.is_one_of(&["required", "exist", "defined"])) }
    }

    // port: src/extractors/plugins/javascript/zod-schemas.ts#ZodReader.headType@1f68a00baa81
    fn zod_type(&mut self, head: &Step<'t>, owner: &str) -> Text<'t> {
        let first = head.first_arg();
        match head.name {
            "string" | "uuid" | "email" | "url" | "cuid" => "string".into(),
            "number" | "bigint" => "number".into(),
            "boolean" => "boolean".into(),
            "date" => "Date".into(),
            "literal" => match first {
                Some(value) if value.is(kinds().string) => quoted(value),
                value => value.map_or("unknown", Node::text).into(),
            },
            "enum" => {
                let values = first.filter(|list| list.is(kinds().array)).into_iter().flat_map(Node::named_children);
                union(values.filter(|value| value.is(kinds().string)).map(quoted).collect()).map_or("string".into(), Text::Owned)
            }
            "array" => format!("{}[]", self.type_of(first, owner)).into(),
            "record" => format!("Record<string, {}>", self.type_of(head.args.last().copied(), owner)).into(),
            "object" => self.object_type(first, owner).unwrap_or("unknown".into()),
            _ => "unknown".into(),
        }
    }

    /// The class of an object, at the line of what is named or at its own.
    ///
    // port: src/extractors/plugins/javascript/zod-schemas.ts#ZodReader.objectClass@6edccbc3f2c8
    fn object_class(&mut self, name: Text<'t>, object: Node<'t>, at: Option<Node<'t>>, base: Option<&'t str>) {
        let properties = entries(object).map(|(key, value)| {
            let key = plain_key(key);
            self.field(value, &format!("{name}_{key}")).property(key.into())
        });
        let properties = properties.collect();
        self.classes.push(Class {
            name,
            extends: base.map(Text::Borrowed),
            markers: vec![self.dialect.marker().into()],
            properties,
            line: at.unwrap_or(object).row() as u32 + 1,
            end_line: object.end_row() as u32 + 1,
            ..Class::default()
        });
    }

    /// The schemas of the file that have a name.
    ///
    // port: src/extractors/plugins/javascript/zod-schemas.ts#readSchemas@1ce735bbaab9
    fn read(mut self, index: &Index<'t>) -> Vec<Class<'t>> {
        let mut done = 0;
        for node in index.of_kinds(&[kinds().variable_declarator, kinds().call_expression]) {
            if node.index() < done {
                continue;
            }
            if node.is(kinds().call_expression) {
                if self.dialect == Dialect::Zod {
                    self.procedure_input(node);
                }
            } else if self.declared(node).is_some() {
                done = node.end_index();
            }
        }
        self.classes
    }

    /// What a procedure takes, where the schema stands in the call itself.
    fn procedure_input(&mut self, call: Node<'t>) {
        let is_input = called_member(call).is_some_and(|member| property_name(member) == "input");
        let argument = is_input.then(|| arguments(call).next()).flatten();
        let object = argument.and_then(|argument| object_literal_of(argument, self.builders, Dialect::Zod));
        if let Some((object, name)) = object.and_then(|object| Some((object, procedure_input_name(call)?))) {
            self.object_class(name.into(), object, Some(call), None);
        }
    }

    /// The schema that a variable is given, or one that adds fields to a named one.
    fn declared(&mut self, declarator: Node<'t>) -> Option<()> {
        let name = declarator.child_of(fields().name, kinds().identifier)?.text();
        let value = declarator.child(fields().value)?;
        if let Some(object) = object_literal_of(value, self.builders, self.dialect) {
            self.object_class(name.into(), object, Some(declarator), None);
            return Some(());
        }
        let member = Some(value).filter(|value| value.is(kinds().call_expression)).and_then(called_member)?;
        let base = member.child_of(fields().object, kinds().identifier)?.text();
        let object = arguments(value).next().filter(|argument| argument.is(kinds().object))?;
        let extends = self.dialect.extending().contains(&property_name(member)) && !self.builders.contains(base);
        extends.then(|| self.object_class(name.into(), object, Some(declarator), Some(base)))
    }
}

/// A schema by its name, and what is said more of it: `address.optional()`.
fn named_schema(node: Node) -> Field {
    let (mut node, mut optional) = (node, false);
    loop {
        if node.is(kinds().identifier) {
            return Field { of: node.text().into(), optional };
        }
        let member = Some(node).filter(|node| node.is(kinds().call_expression)).and_then(called_member);
        let Some((member, object)) = member.and_then(|member| Some((member, member.child(fields().object)?))) else {
            return Field { optional, ..Field::unknown() };
        };
        optional |= ["optional", "nullish", "default"].contains(&property_name(member));
        node = object;
    }
}

/// The object that a schema is made of.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#objectLiteralOf@3fd853c004e2
fn object_literal_of<'t>(value: Node<'t>, builders: &Builders, dialect: Dialect) -> Option<Node<'t>> {
    let chain = chain_of(value, builders)?;
    let head = chain.first().filter(|head| head.name == if dialect == Dialect::Typebox { "Object" } else { "object" })?;
    let later = |name: &str| chain.iter().find(|step| step.name == name).and_then(Step::first_arg);
    let object = head.first_arg().or_else(|| match dialect {
        Dialect::Joi => later("keys"),
        Dialect::Yup => later("shape"),
        _ => None,
    });
    object.filter(|object| object.is(kinds().object))
}

/// The name of what a procedure takes: the keys that lead to it, behind the name of the router.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#procedureInputName@942ff33c9ba2
fn procedure_input_name(call: Node) -> Option<String> {
    /// How far out the router is looked for.
    const FARTHEST: usize = 40;
    let mut keys = Vec::new();
    for around in call.around().take(FARTHEST) {
        if around.is(kinds().pair) {
            keys.push(plain_key(around.child(fields().key)?));
        } else if around.is(kinds().variable_declarator) {
            let router = around.child_of(fields().name, kinds().identifier)?.text();
            keys.reverse();
            return (!keys.is_empty()).then(|| format!("{router}.{}.input", keys.join(".")));
        } else if around.is_one_of(&[kinds().statement_block, kinds().program]) {
            return None;
        }
    }
    None
}

/// The schemas of a file as classes.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#extractZodSchemas@866a2b58c825
pub fn extract_zod_schemas<'t>(index: &Index<'t>) -> Vec<Class<'t>> {
    let text = index.text;
    let schemas = |builders: Builders<'t>, dialect| if builders.is_empty() { Vec::new() } else { Reader::new(&builders, dialect).read(index) };
    let mut all = Vec::new();
    if text.contains("zod") {
        all.extend(schemas(zod_names(text), Dialect::Zod));
        let factories = drizzle_factories(text);
        if !factories.is_empty() {
            all.extend(drizzle_schemas(index, &factories));
        }
    }
    if js_regex!(r"\bjoi\b|celebrate").test(text) {
        all.extend(schemas(joi_names(text), Dialect::Joi));
    }
    if text.contains("yup") {
        all.extend(schemas(yup_names(text), Dialect::Yup));
    }
    if text.contains("typebox") {
        all.extend(schemas(typebox_names(text), Dialect::Typebox));
    }
    all
}

/// What a schema of a table is for.
#[derive(Clone, Copy, PartialEq)]
enum Purpose {
    Insert,
    Select,
    Update,
}

impl Purpose {
    fn of(factory: &str) -> Option<Self> {
        match factory {
            "createInsertSchema" => Some(Purpose::Insert),
            "createSelectSchema" => Some(Purpose::Select),
            "createUpdateSchema" => Some(Purpose::Update),
            _ => None,
        }
    }

    fn markers(self) -> Vec<Text<'static>> {
        let purpose = match self {
            Purpose::Insert => "drizzle-zod:insert",
            Purpose::Select => "drizzle-zod:select",
            Purpose::Update => "drizzle-zod:update",
        };
        vec![Dialect::Zod.marker().into(), purpose.into()]
    }
}

struct Column<'t> {
    name: &'t str,
    of: Text<'t>,
    not_null: bool,
    has_default: bool,
    generated: bool,
}

/// A column by the calls that make it: `text("name").notNull().default("")`.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#columnOf@cf0eb03037f6
fn column_of<'t>(name: &'t str, value: Node<'t>) -> Option<Column<'t>> {
    let mut steps = Vec::new();
    let mut next = Some(value);
    while let Some(call) = next.filter(|node| node.is(kinds().call_expression)) {
        let function = call.child(fields().function)?;
        if function.is(kinds().identifier) {
            steps.push(Step::of(function.text(), call));
            break;
        }
        let member = called_member(call)?;
        steps.push(Step::of(property_name(member), call));
        // In `t.text()` the maker hangs off the parameter of the table's function.
        next = member.child(fields().object).filter(|object| !object.is(kinds().identifier));
    }
    let made = steps.pop()?;
    let has = |names: &[&str]| steps.iter().any(|step| step.is_one_of(names));
    let options = made.args.iter().find(|arg| arg.is(kinds().object)).map_or("", |options| options.text());
    let is_serial = made.is_one_of(&["serial", "smallserial", "bigserial"]);
    let mut of = Text::Borrowed(match made.name {
        "text" | "varchar" | "char" | "uuid" | "citext" | "inet" | "cidr" | "macaddr" | "macaddr8" | "numeric" | "decimal" | "time" | "interval"
        | "longtext" | "mediumtext" | "tinytext" | "binary" | "varbinary" | "year" => "string",
        "bigint" if js_regex!(r#"mode\s*:\s*['"]bigint['"]"#).test(options) => "bigint",
        "integer" | "int" | "int2" | "int4" | "int8" | "smallint" | "tinyint" | "mediumint" | "bigint" | "real" | "doublePrecision" | "double" | "float" => {
            "number"
        }
        _ if is_serial => "number",
        "boolean" => "boolean",
        "timestamp" | "date" | "datetime" if js_regex!(r#"\bmode\s*:\s*['"]string['"]"#).test(options) => "string",
        "timestamp" | "date" | "datetime" => "Date",
        // `/Enum$/`
        other if other.ends_with("Enum") => "string",
        _ => "unknown",
    });
    if has(&["array"]) {
        of = format!("{of}[]").into();
    }
    Some(Column {
        name,
        of,
        not_null: has(&["primaryKey", "notNull"]),
        has_default: is_serial
            || has(&[
                "default",
                "defaultNow",
                "defaultRandom",
                "$default",
                "$defaultFn",
                "$onUpdate",
                "$onUpdateFn",
                "generatedByDefaultAsIdentity",
                "autoincrement",
            ]),
        generated: has(&["generatedAlwaysAs", "generatedAlwaysAsIdentity"]),
    })
}

/// The tables that the file declares.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#drizzleTables@27a69c1ad3a2
fn drizzle_tables<'t>(index: &Index<'t>) -> LookupMap<&'t str, Vec<Column<'t>>> {
    let mut all = LookupMap::new();
    let mut done = 0;
    for declarator in index.of(kinds().variable_declarator) {
        if declarator.index() < done {
            continue;
        }
        let Some((name, table)) = drizzle_table(declarator) else { continue };
        done = declarator.end_index();
        let columns = arguments(table).nth(1);
        let columns = columns.and_then(|columns| if columns.is(kinds().arrow_function) { columns.child(fields().body) } else { Some(columns) });
        let columns = columns.and_then(|columns| columns.under(&[kinds().parenthesized_expression]));
        if let Some(columns) = columns.filter(|columns| columns.is(kinds().object)) {
            all.insert(name, entries(columns).filter_map(|(key, value)| column_of(plain_key(key), value)).collect());
        }
    }
    all
}

/// The name of a table and the call that makes it.
fn drizzle_table(declarator: Node<'_>) -> Option<(&str, Node<'_>)> {
    let name = declarator.child_of(fields().name, kinds().identifier)?;
    let call = declarator.child_of(fields().value, kinds().call_expression)?;
    let function = call.child_of(fields().function, kinds().identifier)?;
    js_regex!(r"^(?:pg|mysql|sqlite|singlestore)Table$").test(function.text()).then_some((name.text(), call))
}

/// The columns that `.omit({ id: true })` or `.pick({ … })` names.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#maskKeys@8a294fe1413c
fn masked<'t>(step: &Step<'t>) -> LookupSet<&'t str> {
    let object = step.first_arg().filter(|object| object.is(kinds().object));
    let pairs = object.into_iter().flat_map(Node::named_children).filter(|child| child.is(kinds().pair));
    pairs.filter_map(|pair| pair.child(fields().key)).map(plain_key).collect()
}

/// The schemas that are made of tables. One of a table from another file extends that table: which of its columns are needed
/// is not known here.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#drizzleSchemas@f72b594f4ff3
fn drizzle_schemas<'t>(index: &Index<'t>, factories: &LookupMap<&str, Purpose>) -> Vec<Class<'t>> {
    let tables = drizzle_tables(index);
    let imported: LookupSet<&str> = js_regex!(r#"import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+['"][^'"]+['"]"#, "g")
        .match_all(index.text)
        .flat_map(|found| found.get(1))
        .flat_map(|braces| braces.split(','))
        .filter_map(|part| js_regex!(r"\s+as\s+").split(trim(part), None).pop().flatten().map(trim))
        .filter(|name| is_name(name))
        .collect();
    if tables.is_empty() && imported.is_empty() {
        return Vec::new();
    }
    let builders = zod_names(index.text);
    let mut reader = Reader::new(&builders, Dialect::Zod);
    let mut all = Vec::new();
    let mut done = 0;
    for declarator in index.of(kinds().variable_declarator) {
        if declarator.index() < done {
            continue;
        }
        let Some((call, rest)) = factory_call(declarator) else { continue };
        done = declarator.end_index();
        let mut args = arguments(call);
        let (table, refined) = (args.next().filter(|table| table.is(kinds().identifier)).map(Node::text), args.next());
        let purpose = call.text_of(fields().function).and_then(|function| factories.get(function));
        let name = declarator.child_of(fields().name, kinds().identifier).map(Node::text);
        let (Some(name), Some(&purpose), Some(table)) = (name, purpose, table) else { continue };
        let class =
            Class { name: name.into(), markers: purpose.markers(), line: index.line(declarator), end_line: index.end_line(declarator), ..Class::default() };
        if let Some(columns) = tables.get(table) {
            all.push(Class { properties: table_fields(name, purpose, columns, refined, &rest, &mut reader), ..class });
        } else if imported.contains(table) {
            all.push(Class { extends: Some(table.into()), ..class });
        }
    }
    all.extend(reader.classes);
    all
}

/// The call of a plain function that the value of a variable begins with, and the calls on what it returns.
fn factory_call<'t>(declarator: Node<'t>) -> Option<(Node<'t>, Vec<Step<'t>>)> {
    let mut rest = Vec::new();
    let mut call = declarator.child_of(fields().value, kinds().call_expression)?;
    while call.child_of(fields().function, kinds().identifier).is_none() {
        let member = called_member(call)?;
        rest.push(Step::of(property_name(member), call));
        call = member.child_of(fields().object, kinds().call_expression)?;
    }
    rest.reverse();
    Some((call, rest))
}

/// The fields of a schema of a table. A schema for a column stands in for its type; a function that changes one does not.
///
// port: src/extractors/plugins/javascript/zod-schemas.ts#drizzleClass@5f49ad823150
fn table_fields<'t>(
    name: &str,
    purpose: Purpose,
    columns: &[Column<'t>],
    refined: Option<Node<'t>>,
    rest: &[Step<'t>],
    reader: &mut Reader<'_, 't>,
) -> Vec<Property<'t>> {
    let mut types: LookupMap<&str, Text> = LookupMap::new();
    for (key, value) in refined.filter(|refined| refined.is(kinds().object)).into_iter().flat_map(entries) {
        if !value.is_one_of(&[kinds().arrow_function, kinds().function_expression]) {
            types.insert(plain_key(key), reader.field(value, &format!("{name}_{}", key.text())).of);
        }
    }
    let written = columns.iter().filter(|column| purpose == Purpose::Select || !column.generated);
    let mut all: Vec<Property> = written
        .map(|column| {
            let of = types.get(column.name).unwrap_or(&column.of).clone();
            let of = if column.not_null { of } else { format!("{of} | null").into() };
            let is_required = match purpose {
                Purpose::Select => true,
                Purpose::Insert => column.not_null && !column.has_default,
                Purpose::Update => false,
            };
            Property { is_required: is_required.then_some(true), ..public_property(column.name.into(), of) }
        })
        .collect();
    for step in rest {
        match step.name {
            "omit" => {
                let left_out = masked(step);
                all.retain(|field| !left_out.contains(&*field.name));
            }
            "pick" => {
                let kept = masked(step);
                all.retain(|field| kept.contains(&*field.name));
            }
            "partial" => all.iter_mut().for_each(|field| field.is_required = None),
            "required" => all.iter_mut().for_each(|field| field.is_required = Some(true)),
            "extend" => {
                for (key, value) in step.first_arg().filter(|object| object.is(kinds().object)).into_iter().flat_map(entries) {
                    let key = plain_key(key);
                    let field = reader.field(value, &format!("{name}_{key}")).property(key.into());
                    all.retain(|field| field.name != key);
                    all.push(field);
                }
            }
            _ => {}
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    /// A class in one line: its name and base, its markers, its lines, and its fields, with `!` where one is needed.
    fn told(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let field = |field: &Property| format!("{}{} {}", field.name, if field.is_required == Some(true) { "!" } else { "" }, field.of.as_deref().unwrap());
            let class = |class: &Class| {
                let fields: Vec<_> = class.properties.iter().map(field).collect();
                let base = class.extends.as_ref().map_or(String::new(), |base| format!("<{base}"));
                format!("{}{base} {} {}-{}: {}", class.name, class.markers.join("+"), class.line, class.end_line, fields.join(", "))
            };
            extract_zod_schemas(index).iter().map(class).collect()
        })
    }

    #[test]
    fn a_schema_is_a_class() {
        let text = r#"import { z } from "zod";
const player = z.object({
  name: z.string().email(), "shirt number": z.number().int().optional(), role: z.enum(["keeper", 'striker']),
  club: clubSchema.optional().nullable(), tags: z.array(z.string()).nullish(), born: z.date().default(now),
  coach: z.object({ since: z.literal("may"), best: z.literal(7), any: z.literal() }).array(),
  goals: z.record(z.string(), z.bigint()), rest: z.tuple([]), odd: a[0], /* so */ kind: z.enum(kinds), ...others, short,
}).strict();
const keeper = player.extend({ saves: z.number() }), other = z.extend({ a: z.any() }), not = z.string();
"#;
        assert_eq!(
            told(text),
            [
                "player_coach zod-schema 5-5: since! 'may', best! 7, any! unknown",
                "player zod-schema 2-7: name! string, shirt number number, role! 'keeper' | 'striker', club clubSchema, tags string[] | null, born Date, \
                 coach! player_coach[], goals! Record<string, number>, rest! unknown, odd! unknown, kind! string",
                "keeper<player zod-schema 8-8: saves! number",
            ]
        );
        assert_eq!(told("import * as v from 'zod/v4'; const club = v.object({ a: v.uuid() })").len(), 1);
        assert_eq!(told("import { z as v, ZodType } from 'zod'; { const club = v.object({ a: v.uuid() }) }").len(), 1);
        assert_eq!(told("import v from 'zod'; const { a } = v.object({}), b = v.object(shape)"), [""; 0]);
    }

    #[test]
    fn a_procedure_names_what_it_takes() {
        let text = r#"import { z } from "zod";
const clubRouter = router({ squad: { "by-id": open.input(z.object({ id: z.string(), of: z.object({}) })).query(f) } });
const found = open.input(z.object({ id: z.string() }));
router({ byId: open.input(z.object({ id: z.string() })) });
const car = garage({ drive: () => { open.input(z.object({ id: z.string() })) } });"#;
        assert_eq!(
            told(text),
            [
                "clubRouter.squad.by-id.input_of zod-schema 2-2: ",
                "clubRouter.squad.by-id.input zod-schema 2-2: id! string, of! clubRouter.squad.by-id.input_of"
            ]
        );
    }

    #[test]
    fn joi_and_yup_say_what_is_needed() {
        let text = r#"import Joi from "joi";
const player = Joi.object().keys({
  name: Joi.string().required(), foot: Joi.string().valid("left", "right").required(), age: Joi.number().allow(null), at: Joi.date(),
  clubs: Joi.array().items(Joi.string()), car: Joi.object({ doors: Joi.bool() }), any: Joi.object(), is: Joi.valid(true, 2, x),
});
const keeper = player.append({ saves: Joi.number() });"#;
        assert_eq!(
            told(text),
            [
                "player_car joi-schema 4-4: doors boolean",
                "player joi-schema 2-5: name! string, foot! 'left' | 'right', age number | null, at Date, clubs string[], car player_car, \
                 any Record<string, unknown>, is true | 2",
                "keeper<player joi-schema 6-6: saves number",
            ]
        );
        assert_eq!(told("import { celebrate, Joi } from 'celebrate'; const club = Joi.object({})").len(), 1);
        assert_eq!(told("import Joi from 'celebrate'; const club = Joi.object({})").len(), 0);
        assert_eq!(told("const J = require('@hapi/joi'); /* joi */ const club = J.object({})").len(), 1);
        let text = r#"import * as yup from "yup";
const club = yup.object().shape({ name: yup.string().defined(), size: yup.mixed().oneOf(["big", 1]), of: yup.array().of(yup.string()).nullable() });
const cup = club.concat({ year: yup.number() });"#;
        assert_eq!(told(text), ["club yup-schema 2-2: name! string, size 'big' | 1, of string[] | null", "cup<club yup-schema 3-3: year number"]);
    }

    #[test]
    fn typebox_fields_are_needed() {
        let text = r#"import { Type as T, Static } from "@sinclair/typebox";
const club = T.Object({
  name: T.String(), size: T.Optional(T.Integer()), of: T.Array(T.Boolean()), is: T.Union([T.Literal("a"), T.Null(), T.Literal(x)]),
  by: T.Record(T.String(), T.Date()), car: T.Object({}), odd: T.Any(), none: T.Array(), no: T.Object(x),
});"#;
        assert_eq!(
            told(text),
            [
                "club_car typebox-schema 4-4: ",
                "club typebox-schema 2-5: name! string, size number, of! boolean[], is! 'a' | null | unknown, by! Record<string, Date>, car! club_car, \
                 odd! unknown, none! unknown[], no! unknown",
            ]
        );
    }

    #[test]
    fn a_table_has_schemas() {
        let text = r#"import { createInsertSchema, createSelectSchema as select, createUpdateSchema } from "drizzle-zod";
import { z } from "zod";
import type { cars, garages as halls } from "./tables";
const players = pgTable("players", (t) => ({
  id: serial().primaryKey(), name: t.text().notNull(), goals: integer("goals").default(0), at: timestamp("at", { mode: "string" }).notNull(),
  "big": bigint({ mode: "bigint" }).array(), foot: footEnum(), sum: real().generatedAlwaysAs(x), more: jsonb(), odd: a.b,
}));
const insert = createInsertSchema(players, { name: z.object({ first: z.string() }), foot: (s) => s.email() });
const row = select(players).pick({ id: true, "name": true }).partial();
const update = createUpdateSchema(players).omit({ at: true, more: true }).required().extend({ id: z.string().optional(), extra: z.number() });
const car = createInsertSchema(cars), hall = select(halls).omit({ a: true }), no = select(garages);"#;
        assert_eq!(
            told(text),
            [
                "insert zod-schema+drizzle-zod:insert 8-8: id number, name! insert_name, goals number | null, at! string, big bigint[] | null, foot string | null, \
                 more unknown | null",
                "row zod-schema+drizzle-zod:select 9-9: id number, name string",
                "update zod-schema+drizzle-zod:update 10-10: name! string, goals! number | null, big! bigint[] | null, foot! string | null, id string, extra! number",
                "car<cars zod-schema+drizzle-zod:insert 11-11: ",
                "hall<halls zod-schema+drizzle-zod:select 11-11: ",
                "insert_name zod-schema 8-8: first! string",
            ]
        );
    }
}
