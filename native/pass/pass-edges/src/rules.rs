//! What a generator of bindings binds, by its rule (`ForeignBindingRule`): the module of a file, and the names in it.

use js_regex::js_regex;
use model::{trim, ForeignBindingRule, ForeignBindingRuleDeclaredClasses, ForeignBindingRuleDecorator, ForeignBindingRuleRename, List, Model, Str};
use std::borrow::Cow;

/// The rules of the project with the model that holds their texts: they are read after the facts of the files.
#[derive(Default)]
pub struct Rules {
    pub model: Model,
    pub of: Vec<ForeignBindingRule>,
}

impl Rules {
    pub(crate) fn iter(&self) -> impl Iterator<Item = Rule<'_>> {
        self.of.iter().map(|of| Rule { model: &self.model, of })
    }
}

/// What a rule asks of a function or of a class.
pub(crate) struct Declared<'a> {
    pub name: &'a str,
    pub is_exported: bool,
    pub decorators: Vec<&'a str>,
}

#[derive(Clone, Copy)]
pub(crate) struct Rule<'a> {
    model: &'a Model,
    of: &'a ForeignBindingRule,
}

impl<'a> Rule<'a> {
    fn text(self, text: Str) -> &'a str {
        self.model.strings.get(text)
    }

    /// A text that says something.
    fn said(self, text: Option<Str>) -> Option<&'a str> {
        model::said(text).map(|text| self.text(text))
    }

    fn list(self, list: Option<List<Str>>) -> impl Iterator<Item = &'a str> {
        list.map_or(&[][..], |list| list.of(self.model)).iter().map(move |text| self.text(*text))
    }

    pub fn output(self) -> &'a str {
        self.text(self.of.output)
    }

    pub fn output_extension(self) -> &'a str {
        self.text(self.of.output_extension)
    }

    pub fn import_prefix(self) -> Option<&'a str> {
        self.said(self.of.import_prefix)
    }

    /// Whether an import that begins with no dot is a path too, and no package.
    pub fn has_bare_paths(self) -> bool {
        self.of.bare_paths.is_some()
    }

    /// The names of the module as a package.
    pub fn package_names(self) -> impl Iterator<Item = &'a str> {
        let name = self.said(self.of.import_module);
        name.into_iter().chain(self.list(self.of.import_also.filter(|_| name.is_some())))
    }

    /// Whether a file has an ending that the rule names for who imports the module.
    pub fn may_import(self, file: &str) -> bool {
        self.list(self.of.importer_extensions).any(|ending| file.ends_with(ending))
    }

    /// Whether the file lies in the module itself.
    pub fn is_in_module(self, file: &str) -> bool {
        self.list(self.of.module_dirs).any(|dir| below(file, dir).is_some()) && self.may_import(file)
    }

    fn decorator(self) -> Option<&'a ForeignBindingRuleDecorator> {
        self.of.decorator.map(|decorator| decorator.of(self.model))
    }

    fn declared_classes(self) -> Option<&'a [ForeignBindingRuleDeclaredClasses]> {
        self.of.declared.map(|declared| declared.of(self.model).classes.of(self.model))
    }

    fn declared_class(self, name: &str) -> Option<&'a ForeignBindingRuleDeclaredClasses> {
        self.declared_classes()?.iter().find(|class| self.text(class.name) == name)
    }

    /// The arguments of the decorators that are the generator's own.
    fn own<'d>(self, spec: &ForeignBindingRuleDecorator, decorators: &[&'d str]) -> Vec<DecoratorArgs<'d>> {
        let name = self.text(spec.name);
        decorators.iter().map(|written| decorator_args(written)).filter(|decorator| decorator.name() == name || decorator.path == name).collect()
    }

    /// The generated module, a path without its ending, that the file is written to.
    // port: src/core/foreign-bindings.ts#moduleOf@65d95ca48b83
    pub fn module_of(self, file: &str) -> Option<String> {
        let (source, output) = (self.text(self.of.source), self.output());
        let source_ending = self.text(self.of.source_extension);
        let stem = file.strip_suffix(source_ending)?;
        let within = below(file, source);
        if self.of.single == Some(true) {
            return (stem == source || within.is_some()).then(|| output.into());
        }
        if stem == source {
            return Some(output.into());
        }
        let within = within?;
        let (dir, name) = within.rsplit_once('/').unwrap_or(("", within));
        // `clubs/mod.rs` is the module `clubs`; the one of the root itself is the output.
        if self.list(self.of.index_files).any(|index| index == name) {
            return Some(if dir.is_empty() { output.into() } else { format!("{output}/{dir}") });
        }
        Some(format!("{output}/{}", within.strip_suffix(source_ending).unwrap_or("")))
    }

    /// The name that the rule binds a function under. An empty one binds nothing.
    // port: src/core/foreign-bindings.ts#boundName@d9bca042903b
    pub fn bound_name<'d>(self, of: &Declared<'d>, in_class: Option<&str>) -> Option<Cow<'d, str>> {
        if !of.is_exported {
            return None;
        }
        if let Some(declared) = self.of.declared {
            let listed = match in_class {
                None => Some(declared.of(self.model).functions),
                Some(class) => self.declared_class(class).map(|class| class.methods),
            };
            if !self.list(listed).any(|name| name == of.name) {
                return None;
            }
        }
        let mut rename = None;
        if let Some(spec) = self.decorator() {
            let own = self.own(spec, &of.decorators);
            if spec.required && own.is_empty() {
                return None;
            }
            for decorator in &own {
                if self.said(spec.skip_argument).is_some_and(|skip| decorator.has(skip)) {
                    return None;
                }
                rename = rename.or_else(|| decorator.named(self.said(spec.rename_argument)?));
            }
        }
        named(match rename.filter(|rename| !rename.is_empty()) {
            Some(rename) => rename.into(),
            None if self.of.rename == ForeignBindingRuleRename::Camel => camel(of.name).into(),
            None => of.name.into(),
        })
    }

    /// Whether the function is what constructing its class runs.
    // port: src/core/foreign-bindings.ts#isConstructor@0c1633dad9dc
    pub fn is_constructor(self, of: &Declared, in_class: &str) -> bool {
        if self.of.declared.is_some() {
            let constructors = self.declared_class(in_class).map(|class| class.constructors);
            return of.name == "new" && self.list(constructors).any(|name| name == "new");
        }
        let Some(spec) = self.decorator() else { return false };
        if let Some(attribute) = self.said(spec.constructor_attribute) {
            return of.name == "new" && of.decorators.iter().any(|written| decorator_args(written).path == attribute);
        }
        let Some(argument) = self.said(spec.constructor_argument) else { return false };
        let name = self.text(spec.name);
        of.decorators.iter().map(|written| decorator_args(written)).any(|decorator| decorator.name() == name && decorator.has(argument))
    }

    /// Whether the rule binds types: by their attribute, or by a declaration.
    // port: src/core/foreign-bindings.ts#bindsClasses@ec88aa781371
    pub fn binds_classes(self) -> bool {
        self.declared_classes().is_some_and(|classes| !classes.is_empty()) || self.decorator().is_some_and(|spec| spec.classes == Some(true) && spec.required)
    }

    /// The name that the rule binds a type under: it declares it, derives the trait, or carries the attribute.
    // port: src/core/foreign-bindings.ts#boundClassName@3739142b45c4
    pub fn bound_class_name<'d>(self, of: &Declared<'d>) -> Option<Cow<'d, str>> {
        if self.of.declared.is_some() {
            return self.declared_class(of.name).and_then(|_| named(of.name.into()));
        }
        match self.decorator().and_then(|spec| self.said(spec.class_derive)) {
            Some(derive) => of.decorators.iter().any(|written| derives(written, derive)).then(|| named(of.name.into())).flatten(),
            None => self.bound_name(of, None),
        }
    }
}

/// A name that says something.
fn named(name: Cow<str>) -> Option<Cow<str>> {
    Some(name).filter(|name| !name.is_empty())
}

/// The path of a file from the folder on.
fn below<'f>(file: &'f str, dir: &str) -> Option<&'f str> {
    file.strip_prefix(dir)?.strip_prefix('/')
}

/// Whether the attribute is `derive(…)` with the trait in it.
fn derives(written: &str, derive: &str) -> bool {
    let Some(start) = js_regex!(r"^derive\s*\(").exec(written, 0) else { return false };
    written[start.end()..].split([',', '(', ')']).any(|one| trim(one).strip_prefix("::").unwrap_or(trim(one)) == derive)
}

/// A decorator as it is written, taken apart.
struct DecoratorArgs<'d> {
    /// Its path without a leading `::`.
    path: &'d str,
    args: Vec<Arg<'d>>,
}

enum Arg<'d> {
    /// `js_name = renewContract`
    Named(&'d str, &'d str),
    /// `constructor`
    Flag(&'d str),
}

impl<'d> DecoratorArgs<'d> {
    fn name(&self) -> &'d str {
        self.path.rsplit("::").next().unwrap_or("")
    }

    fn has(&self, flag: &str) -> bool {
        self.args.iter().any(|arg| matches!(arg, Arg::Flag(name) if *name == flag))
    }

    /// The value of an argument; the last one of a name that is given twice.
    fn named(&self, name: &str) -> Option<&'d str> {
        self.args.iter().rev().find_map(|arg| match arg {
            Arg::Named(of, value) if *of == name => Some(*value),
            _ => None,
        })
    }
}

// port: src/core/foreign-bindings.ts#decoratorArgs@8b08cb9ed36d
fn decorator_args(written: &str) -> DecoratorArgs<'_> {
    let Some(parts) = js_regex!(r"^\s*([\w:]+)\s*(?:\((.*)\))?\s*$", "s").exec(written, 0) else { return DecoratorArgs { path: "", args: Vec::new() } };
    let path = parts.get(1).unwrap_or("");
    DecoratorArgs { path: path.strip_prefix("::").unwrap_or(path), args: parts.get(2).unwrap_or("").split(',').filter_map(decorator_arg).collect() }
}

fn decorator_arg(part: &str) -> Option<Arg<'_>> {
    if let Some(named) = js_regex!(r#"^\s*(\w+)\s*=\s*"?([^"]*?)"?\s*$"#).exec(part, 0) {
        return Some(Arg::Named(named.get(1)?, named.get(2)?));
    }
    Some(trim(part)).filter(|flag| !flag.is_empty()).map(Arg::Flag)
}

/// `renew_contract` → `renewContract`; underscores before the first name go.
// port: src/core/foreign-bindings.ts#camel@872d4342dcc0
fn camel(name: &str) -> String {
    let mut camel = String::with_capacity(name.len());
    let mut rest = name.trim_start_matches('_');
    while let Some(at) = rest.find('_') {
        let after = rest[at..].trim_start_matches('_');
        let next = after.chars().next().filter(|next| next.is_ascii_lowercase() || next.is_ascii_digit());
        camel.push_str(if next.is_some() { &rest[..at] } else { &rest[..rest.len() - after.len()] });
        camel.extend(next.map(|next| next.to_ascii_uppercase()));
        rest = &after[next.map_or(0, char::len_utf8)..];
    }
    camel + rest
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_in_camel_case() {
        let names = ["renew_contract", "_renew__contract", "squad_1st", "squad_", "squad_B", "squad__é_x", "__", "cup"];
        assert_eq!(names.map(camel), ["renewContract", "renewContract", "squad1st", "squad_", "squad_B", "squad__éX", "", "cup"]);
    }

    fn parts(written: &str) -> (String, String, String) {
        let of = decorator_args(written);
        let show = |arg: &Arg| match arg {
            Arg::Named(name, value) => format!("{name}={value}"),
            Arg::Flag(flag) => (*flag).into(),
        };
        (of.name().into(), of.path.into(), of.args.iter().map(show).collect::<Vec<_>>().join("|"))
    }

    #[test]
    fn a_decorator_is_taken_apart() {
        let of = |name: &str, path: &str, args: &str| (name.to_string(), path.to_string(), args.to_string());
        assert_eq!(parts("bind"), of("bind", "bind", ""));
        assert_eq!(
            parts(" ::cup::bind ( js_name = \"renewContract\" , constructor,, skip )\n"),
            of("bind", "cup::bind", "js_name=renewContract|constructor|skip")
        );
        assert_eq!(parts("bind(js_name = renew contract )"), of("bind", "bind", "js_name=renew contract"));
        assert_eq!(parts("bind(js_name = \"a\"b\")"), of("bind", "bind", "js_name = \"a\"b\""), "a quote too many is no name");
        assert_eq!(parts("bind(a,\nb)"), of("bind", "bind", "a|b"));
        assert_eq!(parts("bind[a]"), of("", "", ""));
    }

    #[test]
    fn a_trait_is_derived() {
        assert!(derives("derive(Debug, ::cup::Object)", "cup::Object"));
        assert!(derives("derive (Object)", "Object"));
        assert!(!derives("derive(Objects)", "Object"));
        assert!(!derives("serde(derive(Object))", "Object"));
    }
}
