//! The symbol index as text: the table and what stands beside it. The keys of a record are in the order of the alphabet.

use super::pair;
use crate::tables::{Held, Overload, Rest};
use crate::{SymbolDef, SymbolIndex};
use link_api::{NumberTable, Run, Text};
use model::{FileAnalysis, FileId, FunctionInfoGeneric, Id, Kind, Writer};

/// The entries of `held` by file, in the order in which their keys came: a line for each file that can have one.
pub(super) fn symbol_lines(run: &Run, symbols: &SymbolIndex, held: Held) -> String {
    let rows = by_file(run, symbols.table(held));
    let line = |file: FileId| {
        pair(run.path(file), |line| {
            line.open(Kind::Object);
            line.key("$map");
            line.open(Kind::List);
            for (key, made) in &rows[file.index()] {
                line.item();
                line.open(Kind::List);
                line.item();
                line.text(run.texts.get(*key));
                line.item();
                let (def, rest) = &symbols.made[**made as usize];
                definition(run, line, def, rest);
                line.close(Kind::List);
            }
            line.close(Kind::List);
            line.close(Kind::Object);
        })
    };
    match held {
        Held::Name => run.files().iter().map(|file| line(file.file_path)).collect(),
        _ => symbols.keyed.iter().map(|file| line(*file)).collect(),
    }
}

/// The names that several declare, for each file that has one.
pub(super) fn several_lines(run: &Run, symbols: &SymbolIndex) -> String {
    let rows = by_file(run, &symbols.several);
    let line = |(file, names): (&FileAnalysis, &Vec<(Text, &())>)| pair(run.path(file.file_path), |line| texts(run, line, names.iter().map(|(name, _)| *name)));
    run.files().iter().zip(&rows).filter(|(_, names)| !names.is_empty()).map(line).collect()
}

fn by_file<'t, V>(run: &Run, table: &'t NumberTable<(FileId, Text), V>) -> Vec<Vec<(Text, &'t V)>> {
    let mut of_file: Vec<Vec<(Text, &V)>> = run.files().iter().map(|_| Vec::new()).collect();
    for ((file, key), value) in table.rows() {
        of_file[file.index()].push((*key, value));
    }
    of_file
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
    use crate::{build_symbol_index, CutAnswers, Twins};

    const FILES: &str = concat!(
        r#"[{"filePath":"clubs/Club.java","language":"java","functions":[],"imports":[],"exports":[],"classes":["#,
        r#"{"name":"Club","line":1,"endLine":30,"methods":[{"name":"sign","line":3,"endLine":4,"returnType":"Player","params":[{"name":"player"}]},"#,
        r#"{"name":"sign","line":5,"endLine":6}]},"#,
        r#"{"name":"Kit","owner":"Club","line":10,"endLine":20,"methods":[{"name":"sign","line":11,"endLine":12}]},"#,
        r#"{"name":"Board","line":40,"endLine":50,"methods":[{"name":"sign","line":41,"endLine":42}]}]},"#,
        r#"{"filePath":"clubs/pitch.go","language":"go","functions":[{"name":"mow","line":1,"endLine":2}],"imports":[],"exports":[],"classes":[]}]"#
    );

    fn lines(tell: impl FnOnce(&Run, &SymbolIndex) -> String) -> Vec<String> {
        let mut found = Vec::new();
        with_run(FILES, NO_FACTS, |run| {
            let symbols = build_symbol_index(run, &Twins::of_files(run), &CutAnswers::default()).expect("no type is asked about");
            found = tell(run, &symbols).lines().map(String::from).collect();
        });
        found
    }

    #[test]
    fn a_definition_has_the_fields_that_it_says() {
        let rows = [
            r#"["Club",{"endLine":30,"line":1,"name":"Club"}]"#,
            r#"["Club.sign",{"endLine":6,"line":5,"name":"Club.sign","overloads":[{"arity":1,"ret":"Player"},{"arity":0}]}]"#,
        ];
        assert!(lines(|run, symbols| symbol_lines(run, symbols, Held::Name))[0].starts_with(&format!(r#"["clubs/Club.java",{{"$map":[{}"#, rows.join(","))));
        assert_eq!(
            lines(|run, symbols| symbol_lines(run, symbols, Held::Name))[1],
            r#"["clubs/pitch.go",{"$map":[["mow",{"endLine":2,"line":1,"name":"mow","returnType":null}]]}]"#
        );
    }

    #[test]
    fn a_path_is_told_beside_the_names() {
        let kit = r#"["clubs/Club.java",{"$map":[["Club.Kit",{"endLine":20,"line":10,"name":"Kit"}]]}]"#;
        assert_eq!(lines(|run, symbols| symbol_lines(run, symbols, Held::NestedClass)), [kit]);
        let sign = r#"["Club.Kit.sign",{"endLine":12,"first":{"arity":0},"line":11,"name":"Kit.sign","returnType":null}]"#;
        assert_eq!(lines(|run, symbols| symbol_lines(run, symbols, Held::Path)), [format!(r#"["clubs/Club.java",{{"$map":[{sign}]}}]"#)]);
        assert_eq!(lines(|run, symbols| symbol_lines(run, symbols, Held::Twin)), [r#"["clubs/Club.java",{"$map":[]}]"#], "a file with a path may have twins");
        assert_eq!(lines(several_lines), [r#"["clubs/Club.java",["sign"]]"#], "the file without such a name has no line");
    }
}
