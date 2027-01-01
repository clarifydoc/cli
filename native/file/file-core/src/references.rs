//! The types that the declarations of a file name (`src/core/type-reference-extractor.ts`).

use std::borrow::Cow;

use lookup::LookupSet;
use model::type_text::bare_supertype_name;
use model::{Kind, Writer};

use crate::analysis::write_items;
use crate::facts::{by_entity, Class, Function, Relation};
use crate::measures::called_types;
use crate::type_names::type_names;

/// Names that stand for no type of the project where they are declared.
type Placeholders<'a> = Vec<&'a [Cow<'a, str>]>;

/// The records of the list `typeReferences`, JSON at once: what they are read from need not outlast the reading.
pub struct References<'a> {
    items: Writer,
    path: &'a str,
    builtin_types: &'a [&'a str],
}

/// A type that is named at a line of the file.
struct TypeReference<'t> {
    raw: &'t str,
    name: &'t str,
    usage: &'static str,
    line: u32,
    /// What names it: a function, a class, a field of one.
    symbol: &'t str,
    confidence: &'static str,
    class: Option<&'t str>,
}

impl<'a> References<'a> {
    pub fn new(path: &'a str, builtin_types: &'a [&'a str]) -> Self {
        References { items: Writer::default(), path, builtin_types }
    }

    /// Writes the list, if there is something in it.
    pub fn write(self, out: &mut Writer) {
        if !self.items.is_empty() {
            out.key("typeReferences").open(Kind::List);
            write_items(out, &self.items.finish());
            out.close(Kind::List);
        }
    }

    /// What the types of a file and their methods name. `relations` are those of all of them.
    ///
    // port: src/core/type-reference-extractor.ts#extractTypeReferences@c6e043913295
    pub fn classes(&mut self, classes: &[Class], relations: &[Relation]) {
        let generic: Vec<&Class> = classes.iter().filter(|class| !class.type_parameters.is_empty()).collect();
        let relations = by_entity(relations);
        for class in classes {
            let outer =
                generic.iter().filter(|outer| encloses((outer.line, outer.end_line), (class.line, class.end_line))).map(|outer| &*outer.type_parameters);
            self.class(class, relations.get(&*class.name).map_or(&[], Vec::as_slice), outer.collect());
            for method in &class.methods {
                self.calls(method, &[&class.name, ".", &method.name].concat(), Some(&class.name));
            }
        }
    }

    // port: src/core/type-reference-extractor.ts#emitClassRefs@23cfe2282990
    fn class(&mut self, class: &Class, relations: &[&Relation], outer: Placeholders) {
        let mut unknown = outer;
        unknown.push(&class.type_parameters);
        let field = |name: &str| [&class.name, ".", name].concat();
        let mut named = |of: &str, usage, symbol: &str| self.types(of, usage, class.line, symbol, Some(&class.name), &unknown);
        if let Some(of) = class.extends.as_deref() {
            named(of, "extends", &class.name);
        }
        // port: src/core/typed-receivers.ts#declaredSupertypes@d3cc01fbd56d
        let held: LookupSet<&str> = relations.iter().map(|relation| &*relation.to_entity).collect();
        for of in class.implements.iter().filter(|of| !held.contains(bare_supertype_name(of))) {
            named(of, "implements", &class.name);
        }
        for relation in relations {
            named(&relation.to_entity, "field", &field(&relation.from_field));
        }
        for (name, of) in class.fields.iter().filter_map(|field| Some((&field.name, field.of.as_deref()?))) {
            named(of, "field", &field(name));
        }
        for method in &class.methods {
            self.signature(method, &field(&method.name), Some(&class.name), &unknown);
        }
    }

    /// What a function that is no method names.
    pub fn function(&mut self, function: &Function) {
        self.signature(function, &function.name, None, &[]);
        self.calls(function, &function.name, None);
    }

    // port: src/core/type-reference-extractor.ts#emitFunctionRefs@aba6ac122c26
    fn signature(&mut self, function: &Function, symbol: &str, class: Option<&str>, outer: &[&[Cow<str>]]) {
        let mut unknown = outer.to_vec();
        unknown.push(&function.type_parameters);
        if let Some(generic) = &function.generic {
            unknown.push(&generic.type_params);
        }
        for of in function.params.iter().filter_map(|param| param.of.as_deref()) {
            self.types(of, "parameter", function.line, symbol, class, &unknown);
        }
        if let Some(of) = function.return_type.as_deref() {
            self.types(of, "return", function.line, symbol, class, &unknown);
        }
    }

    // port: src/extractors/shared/type-parser.ts#emitTypeRefs@77e54a6065b6
    fn types(&mut self, of: &str, usage: &'static str, line: u32, symbol: &str, class: Option<&str>, unknown: &[&[Cow<str>]]) {
        for named in type_names(of, self.builtin_types) {
            if !unknown.iter().any(|names| names.iter().any(|name| name == named.name)) {
                let usage = if named.argument { "generic-arg" } else { usage };
                self.add(TypeReference { raw: named.raw, name: named.name, usage, line, symbol, confidence: "EXTRACTED", class });
            }
        }
    }

    /// The types that a function names in a call of one of their members.
    ///
    // port: src/core/type-reference-extractor.ts#emitClassMethodCallRefs@e469c88e8225
    pub fn calls(&mut self, function: &Function, symbol: &str, class: Option<&str>) {
        for (name, line) in called_types(function.calls.iter().map(|call| (&*call.name, call.line)), self.builtin_types) {
            self.called(name, line, symbol, class);
        }
    }

    /// A type that a function names in a call.
    pub fn called(&mut self, name: &str, line: u32, symbol: &str, class: Option<&str>) {
        self.add(TypeReference { raw: name, name, usage: "instantiation", line, symbol, confidence: "INFERRED", class });
    }

    fn add(&mut self, of: TypeReference) {
        self.items.item();
        self.items.object(|out| {
            out.key("rawType").text(of.raw);
            out.key("typeName").text(of.name);
            out.key("usageKind").text(of.usage);
            out.key("sourceFile").text(self.path);
            out.key("sourceLine").whole(of.line.into());
            out.key("sourceSymbol").text(of.symbol);
            out.key("confidence").text(of.confidence);
            // A class can have an empty name: a schema has that of its file, and a file can be named `.yaml`.
            if let Some(class) = of.class.filter(|class| !class.is_empty()) {
                out.key("sourceClass").text(class);
            }
        });
    }
}

/// Whether a class stands in another one, by the lines of the first and the last of each.
///
// port: src/core/class-nesting.ts#classEncloses@ada77bef829b
pub fn encloses(outer: (u32, u32), inner: (u32, u32)) -> bool {
    outer.0 <= inner.0 && inner.1 <= outer.1 && outer != inner
}
