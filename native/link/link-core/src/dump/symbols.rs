//! The symbol index as text: the table and what stands beside it. The keys of a record are in the order of the alphabet.

use super::lines::{map, pair, texts, Record};
use crate::tables::{Held, Overload, Rest};
use crate::{SymbolDef, SymbolIndex};
use link_api::{NumberTable, Run, Text};
use model::{FileAnalysis, FileId, FunctionInfoGeneric, Id, Writer};

/// The entries of `held` by file, in the order in which their keys came: a line for each file that can have one.
pub(super) fn symbol_lines(run: &Run, symbols: &SymbolIndex, held: Held) -> String {
    let rows = by_file(run, symbols.table(held));
    let line = |file: FileId| {
        pair(run.path(file), |line| {
            let rows = rows[file.index()].iter().map(|(key, made)| (run.texts.get(*key), **made));
            map(line, rows, |line, made| definition(run, line, symbols, made));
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

/// A definition by its place in the index.
pub(super) fn definition(run: &Run, line: &mut Writer, symbols: &SymbolIndex, made: u32) {
    let (def, rest) = &symbols.made[made as usize];
    definition_with(run, line, def, rest);
}

/// A definition that may be changed for one call, with what leads to its [`Rest`].
pub(super) fn definition_with(run: &Run, line: &mut Writer, def: &SymbolDef, rest: &Rest) {
    let mut record = Record::new(run).text("name", def.name).number("line", def.line).number("endLine", rest.end_line);
    for (key, flag) in [
        ("classLevel", SymbolDef::CLASS_LEVEL),
        ("companionOnly", SymbolDef::COMPANION_ONLY),
        ("explicitOnly", SymbolDef::EXPLICIT_ONLY),
        ("overridesBase", SymbolDef::OVERRIDES_BASE),
        ("privateMember", SymbolDef::PRIVATE_MEMBER),
        ("returnsInstance", SymbolDef::RETURNS_INSTANCE),
        ("returnsOwnClass", SymbolDef::RETURNS_OWN_CLASS),
        ("traitImpl", SymbolDef::TRAIT_IMPL),
    ] {
        record = record.flag(key, def.has(flag));
    }
    record = record.flag("reexport", def.reexport()).flag("traitAmbiguous", def.trait_ambiguous()).flag("uncallable", def.uncallable());
    record = record
        .text("declaredReturn", rest.declared_return)
        .text("restrictedTo", rest.restricted_to)
        .text("returnPath", rest.return_path)
        .text("returnsModule", rest.returns_module);
    record = record.number("passesElement", rest.passes_element).number("passesThrough", rest.passes_through);
    record = generic(run, record, rest.generic);
    if let Some(first) = &rest.first {
        record = record.with("first", |line| overload(run, first).write(line));
    }
    if let Some(overloads) = &rest.overloads {
        record = record.with("overloads", |line| line.list(overloads.borrow().iter(), |line, one| overload(run, one).write(line)));
    }
    if let Some(returned) = rest.return_type {
        record = record.text_or_null("returnType", returned);
    }
    if !rest.type_parameter_names.is_empty() {
        record = record.with("typeParameterNames", |line| texts(run, line, rest.type_parameter_names.iter().copied()));
    }
    record.write(line);
}

fn overload<'r, 'm>(run: &'r Run<'m>, overload: &Overload) -> Record<'r, 'm> {
    generic(run, Record::new(run).with("arity", |line| line.whole(i64::from(overload.arity))).text("ret", overload.returned), overload.generic)
}

fn generic<'r, 'm>(run: &'r Run<'m>, record: Record<'r, 'm>, generic: Option<Id<FunctionInfoGeneric>>) -> Record<'r, 'm> {
    let Some(generic) = generic else { return record };
    let sorted = Record::of(run, generic.of(run.model()));
    record.with("generic", |line| sorted.write(line))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{symbols_of, with_facts, NO_FACTS};

    const FILES: &str = concat!(
        r#"[{"filePath":"clubs/Club.java","language":"java","classes":["#,
        r#"{"name":"Club","line":1,"endLine":30,"methods":[{"name":"sign","line":3,"endLine":4,"returnType":"Player","params":[{"name":"player"}]},"#,
        r#"{"name":"sign","line":5,"endLine":6}]},"#,
        r#"{"name":"Kit","owner":"Club","line":10,"endLine":20,"methods":[{"name":"sign","line":11,"endLine":12}]},"#,
        r#"{"name":"Board","line":40,"endLine":50,"methods":[{"name":"sign","line":41,"endLine":42}]}]},"#,
        r#"{"filePath":"clubs/pitch.go","language":"go","functions":[{"name":"mow","line":1,"endLine":2}]}]"#
    );

    fn lines(tell: impl FnOnce(&Run, &SymbolIndex) -> String) -> Vec<String> {
        with_facts(FILES, NO_FACTS, |run| {
            let symbols = symbols_of(run).expect("no type is asked about");
            tell(run, &symbols).lines().map(String::from).collect()
        })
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
