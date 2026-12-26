//! The symbol index as text: the table and what stands beside it. The keys of a record are in the order of the alphabet.

use super::pair;
use crate::tables::{Held, Overload, Rest, SymbolDetail};
use crate::{SymbolDef, SymbolIndex};
use link_api::{Run, Text};
use model::{FileId, FunctionInfoGeneric, Id, Kind, Writer};

/// A line for each file: the entries of `held` in the order in which their keys came.
pub(super) fn symbol_lines(run: &Run, symbols: &SymbolIndex, held: Held) -> String {
    let mut of_file: Vec<Vec<(usize, &SymbolDetail)>> = vec![Vec::new(); run.files().len()];
    let mut keyed = vec![false; run.files().len()];
    for (at, detail) in symbols.details.iter().enumerate() {
        if detail.held == held {
            of_file[detail.file.index()].push((at, detail));
        }
        keyed[detail.file.index()] |= detail.held == Held::Keyed;
    }
    let has_line = |file: FileId| match held {
        Held::Name => true,
        Held::Several => !of_file[file.index()].is_empty(),
        _ => keyed[file.index()],
    };
    let line = |file: FileId| {
        pair(run.path(file), |line| match held {
            Held::Several => texts(run, line, of_file[file.index()].iter().map(|(_, detail)| detail.key)),
            _ => {
                line.open(Kind::Object);
                line.key("$map");
                line.open(Kind::List);
                for (at, detail) in &of_file[file.index()] {
                    line.item();
                    line.open(Kind::List);
                    line.item();
                    line.text(run.texts.get(detail.key));
                    line.item();
                    definition(run, line, held_definition(symbols, *at, detail), &detail.rest);
                    line.close(Kind::List);
                }
                line.close(Kind::List);
                line.close(Kind::Object);
            }
        })
    };
    run.files().iter().map(|file| file.file_path).filter(|file| has_line(*file)).map(line).collect()
}

/// What the table itself answers, so that a key it does not find ends the comparison.
fn held_definition<'s>(symbols: &'s SymbolIndex, at: usize, detail: &SymbolDetail) -> &'s SymbolDef {
    let key = (detail.file, detail.key);
    let definitions = &symbols.definitions;
    let found = match detail.held {
        Held::Name => definitions.at.get(&key).filter(|row| **row as usize == at).map(|row| &definitions.rows[*row as usize].2),
        Held::Twin => definitions.twin.get(&key),
        Held::Path => definitions.qualified.get(&key),
        Held::NestedClass => symbols.nested_classes.get(&key),
        Held::Several | Held::Keyed => None,
    };
    found.expect("the entry that is told of")
}

fn definition(run: &Run, line: &mut Writer, def: &SymbolDef, rest: &Rest) {
    line.open(Kind::Object);
    flag(line, "classLevel", def.has(SymbolDef::CLASS_LEVEL));
    flag(line, "companionOnly", def.has(SymbolDef::COMPANION_ONLY));
    text(run, line, "declaredReturn", rest.declared_return);
    number(line, "endLine", Some(rest.end_line));
    flag(line, "explicitOnly", def.has(SymbolDef::EXPLICIT_ONLY));
    if let Some(first) = &rest.first {
        line.key("first");
        overload(run, line, first);
    }
    generic(run, line, rest.generic);
    number(line, "line", Some(def.line));
    text(run, line, "name", Some(def.name));
    if let Some(overloads) = &rest.overloads {
        line.key("overloads");
        line.open(Kind::List);
        for one in overloads.borrow().iter() {
            line.item();
            overload(run, line, one);
        }
        line.close(Kind::List);
    }
    flag(line, "overridesBase", def.has(SymbolDef::OVERRIDES_BASE));
    number(line, "passesElement", rest.passes_element);
    number(line, "passesThrough", rest.passes_through);
    flag(line, "privateMember", def.has(SymbolDef::PRIVATE_MEMBER));
    flag(line, "reexport", def.reexport());
    text(run, line, "restrictedTo", rest.restricted_to);
    match rest.return_type {
        Some(None) => {
            line.key("returnType");
            line.null();
        }
        said => text(run, line, "returnType", said.flatten()),
    }
    flag(line, "returnsInstance", def.has(SymbolDef::RETURNS_INSTANCE));
    text(run, line, "returnsModule", rest.returns_module);
    flag(line, "returnsOwnClass", def.has(SymbolDef::RETURNS_OWN_CLASS));
    flag(line, "traitAmbiguous", def.trait_ambiguous());
    flag(line, "traitImpl", def.has(SymbolDef::TRAIT_IMPL));
    if !rest.type_parameter_names.is_empty() {
        line.key("typeParameterNames");
        texts(run, line, rest.type_parameter_names.iter().copied());
    }
    flag(line, "uncallable", def.uncallable());
    line.close(Kind::Object);
}

fn overload(run: &Run, line: &mut Writer, overload: &Overload) {
    line.open(Kind::Object);
    line.key("arity");
    line.whole(i64::from(overload.arity));
    generic(run, line, overload.generic);
    text(run, line, "ret", overload.returned);
    line.close(Kind::Object);
}

fn generic(run: &Run, line: &mut Writer, generic: Option<Id<FunctionInfoGeneric>>) {
    let Some(generic) = generic.map(|generic| generic.of(run.model())) else { return };
    line.key("generic");
    line.open(Kind::Object);
    line.key("params");
    line.open(Kind::List);
    for param in generic.params.of(run.model()) {
        line.item();
        match param {
            Some(param) => line.text(run.text(*param)),
            None => line.null(),
        }
    }
    line.close(Kind::List);
    line.key("typeParams");
    texts(run, line, generic.type_params.of(run.model()).iter().map(|name| Text::from(*name)));
    line.close(Kind::Object);
}

/// Written only where it is `true`, as the TypeScript sets it.
fn flag(line: &mut Writer, key: &str, value: bool) {
    if value {
        line.key(key);
        line.boolean(true);
    }
}

fn text(run: &Run, line: &mut Writer, key: &str, value: Option<Text>) {
    if let Some(value) = value {
        line.key(key);
        line.text(run.texts.get(value));
    }
}

fn number(line: &mut Writer, key: &str, value: Option<u32>) {
    if let Some(value) = value {
        line.key(key);
        line.whole(i64::from(value));
    }
}

fn texts(run: &Run, line: &mut Writer, names: impl Iterator<Item = Text>) {
    line.open(Kind::List);
    for name in names {
        line.item();
        line.text(run.texts.get(name));
    }
    line.close(Kind::List);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::testing::{with_run, NO_FACTS};
    use crate::{build_symbol_index, CutAnswers};

    const FILES: &str = concat!(
        r#"[{"filePath":"clubs/Club.java","language":"java","functions":[],"imports":[],"exports":[],"classes":["#,
        r#"{"name":"Club","line":1,"endLine":30,"methods":[{"name":"sign","line":3,"endLine":4,"returnType":"Player","params":[{"name":"player"}]},"#,
        r#"{"name":"sign","line":5,"endLine":6}]},"#,
        r#"{"name":"Kit","owner":"Club","line":10,"endLine":20,"methods":[{"name":"sign","line":11,"endLine":12}]},"#,
        r#"{"name":"Board","line":40,"endLine":50,"methods":[{"name":"sign","line":41,"endLine":42}]}]},"#,
        r#"{"filePath":"clubs/pitch.go","language":"go","functions":[{"name":"mow","line":1,"endLine":2}],"imports":[],"exports":[],"classes":[]}]"#
    );

    fn lines(held: Held) -> Vec<String> {
        let mut found = Vec::new();
        with_run(FILES, NO_FACTS, |run| {
            let symbols = build_symbol_index(run, &CutAnswers::default()).expect("no type is asked about");
            found = symbol_lines(run, &symbols, held).lines().map(String::from).collect();
        });
        found
    }

    #[test]
    fn a_definition_has_the_fields_that_it_says() {
        let rows = [
            r#"["Club",{"endLine":30,"line":1,"name":"Club"}]"#,
            r#"["Club.sign",{"endLine":6,"line":5,"name":"Club.sign","overloads":[{"arity":1,"ret":"Player"},{"arity":0}]}]"#,
        ];
        assert!(lines(Held::Name)[0].starts_with(&format!(r#"["clubs/Club.java",{{"$map":[{}"#, rows.join(","))));
        assert_eq!(lines(Held::Name)[1], r#"["clubs/pitch.go",{"$map":[["mow",{"endLine":2,"line":1,"name":"mow","returnType":null}]]}]"#);
    }

    #[test]
    fn a_path_is_told_beside_the_names() {
        let kit = r#"["clubs/Club.java",{"$map":[["Club.Kit",{"endLine":20,"line":10,"name":"Kit"}]]}]"#;
        assert_eq!(lines(Held::NestedClass), [kit]);
        let sign = r#"["Club.Kit.sign",{"endLine":12,"first":{"arity":0},"line":11,"name":"Kit.sign","returnType":null}]"#;
        assert_eq!(lines(Held::Path), [format!(r#"["clubs/Club.java",{{"$map":[{sign}]}}]"#)]);
        assert_eq!(lines(Held::Twin), [r#"["clubs/Club.java",{"$map":[]}]"#], "a file with a path may have twins");
        assert_eq!(lines(Held::Several), [r#"["clubs/Club.java",["sign"]]"#], "the file without such a name has no line");
    }
}
