//! The types that the declarations of a file name (`src/core/type-reference-extractor.ts`).

use std::borrow::Cow;

use file_core::facts::Function;
use file_core::{type_names, type_references, TypeReference};
use lookup::{LookupMap, LookupSet};
use model::type_text::bare_supertype_name;
use model::Writer;

use crate::class::Class;
use crate::entities::Relation;
use crate::program::Draft;

/// Names that stand for no type of the project where they are declared.
type Placeholders<'a> = Vec<&'a [Cow<'a, str>]>;

/// Writes them as a list, where there are any.
///
// port: src/core/type-reference-extractor.ts#extractTypeReferences@c6e043913295
pub fn write(out: &mut Writer, draft: &Draft, relations: &[Relation], builtin_types: &[&str], path: &str) {
    let mut writer = References { out, builtin_types, path, is_open: false };
    let is_generic = |class: &&Class| !class.type_parameters.is_empty();
    let generic: Vec<&Class> = draft.classes.iter().filter(is_generic).collect();
    let mut by_entity: LookupMap<&str, Vec<&Relation>> = LookupMap::new();
    relations.iter().for_each(|relation| by_entity.entry(&*relation.from_entity).or_default().push(relation));
    for class in &draft.classes {
        let outer = generic.iter().filter(|outer| encloses(outer, class)).map(|outer| &*outer.type_parameters);
        writer.class(class, by_entity.get(&*class.name).map_or(&[], Vec::as_slice), outer.collect());
        for method in &class.methods {
            writer.calls(method, &[&class.name, ".", &method.name].concat(), Some(&class.name));
        }
    }
    for function in &draft.functions {
        writer.signature(function, &function.name, None, &[]);
        writer.calls(function, &function.name, None);
    }
    writer.end();
}

// port: src/core/class-nesting.ts#classEncloses@ada77bef829b
fn encloses(outer: &Class, inner: &Class) -> bool {
    let (outer, inner) = ((outer.line, outer.end_line), (inner.line, inner.end_line));
    outer.0 <= inner.0 && inner.1 <= outer.1 && outer != inner
}

struct References<'o, 'a> {
    out: &'o mut Writer,
    builtin_types: &'a [&'a str],
    path: &'a str,
    is_open: bool,
}

impl References<'_, '_> {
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

    fn types(&mut self, of: &str, usage: &'static str, line: u32, symbol: &str, class: Option<&str>, unknown: &[&[Cow<str>]]) {
        for named in type_names(of, self.builtin_types) {
            if !unknown.iter().any(|names| names.iter().any(|name| name == named.name)) {
                let usage = if named.argument { "generic-arg" } else { usage };
                self.write(&TypeReference { raw: named.raw, name: named.name, usage, line, symbol: symbol.into(), confidence: "EXTRACTED", class });
            }
        }
    }

    fn calls(&mut self, function: &Function, symbol: &str, class: Option<&str>) {
        let calls = function.calls.iter().map(|call| (&*call.name, call.line));
        for mut reference in type_references(std::iter::once((symbol, calls)), self.builtin_types) {
            reference.class = class;
            self.write(&reference);
        }
    }

    fn write(&mut self, reference: &TypeReference) {
        if !std::mem::replace(&mut self.is_open, true) {
            self.out.key("typeReferences").open(model::Kind::List);
        }
        reference.write(self.out, self.path);
    }

    fn end(self) {
        if self.is_open {
            self.out.close(model::Kind::List);
        }
    }
}
