//! What implements what: the table and the answers of `crate::contracts`.

use super::lines::{at, entry, in_file, list, map, pair, texts, Places, Record};
use super::{told, Asked};
use crate::{Cx, Implementation, InterfaceEntry, InterfaceId, InterfaceMethod, MethodSignature, Res};
use link_api::{NumberMap, Run, Text};
use model::Writer;

pub(super) fn lines(cx: Cx, name: &str) -> Option<String> {
    match name {
        "interfaceImplMap" => Some(Interfaces::of(cx).lines()),
        _ => None,
    }
}

/// The interfaces while they are written.
struct Interfaces<'r, 'm> {
    cx: Cx<'r, 'm>,
    places: Places,
    /// The first key that an entry stands under.
    keys: NumberMap<InterfaceId, String>,
}

impl<'r, 'm> Interfaces<'r, 'm> {
    fn of(cx: Cx<'r, 'm>) -> Self {
        let mut keys = NumberMap::default();
        for ((file, name), id) in cx.tables.interfaces.rows() {
            if !keys.contains_key(id) {
                keys.insert(*id, in_file(cx.run, *file, *name));
            }
        }
        Interfaces { cx, places: Places::of(cx.run), keys }
    }

    fn lines(&self) -> String {
        let interfaces = &self.cx.tables.interfaces;
        let line =
            |((file, name), id): &((_, Text), InterfaceId)| pair(&in_file(self.cx.run, *file, *name), |line| self.record(interfaces.at(*id)).write(line));
        interfaces.rows().iter().map(line).collect()
    }

    fn record(&self, interface: &InterfaceEntry) -> Record<'r, 'm> {
        let run = self.cx.run;
        let mut record = Record::new(run).text("interfaceName", interface.name).file("interfaceFile", interface.file).flag("structural", interface.structural);
        if let Some(class) = interface.declaration {
            record = record.with("declaration", |line| at(line, &self.places.class(class)));
        }
        if let Some(over) = &interface.over {
            record = record.with("over", |line| Record::new(run).text("name", over.name).file("file", over.file).write(line));
        }
        if !interface.extended_by.is_empty() {
            record = record.with("extendedBy", |line| list(line, &interface.extended_by, |line, by| self.mention(line, *by)));
        }
        record = record.with("impls", |line| list(line, &interface.impls, |line, one| self.implementation(one).write(line)));
        record.with("methods", |line| list(line, &interface.methods, |line, one| self.method(one).write(line)))
    }

    /// An entry within another one. The one that no key stands for any more is written out.
    fn mention(&self, line: &mut Writer, id: InterfaceId) {
        match self.keys.get(&id) {
            Some(key) => entry(line, key),
            None => self.record(self.cx.tables.interfaces.at(id)).write(line),
        }
    }

    fn implementation(&self, one: &Implementation) -> Record<'r, 'm> {
        let Cx { run, tables, .. } = self.cx;
        let methods = tables.interfaces.methods(one.methods).rows().iter().map(|(name, place)| (run.texts.get(*name), place));
        let record = Record::new(run).text("className", one.class).text("twinKey", one.twin_key).file("classFile", one.file);
        record.with("methods", |line| map(line, methods, |line, place| Record::new(run).text("name", place.name).number("line", place.line).write(line)))
    }

    fn method(&self, method: &InterfaceMethod) -> Record<'r, 'm> {
        let run = self.cx.run;
        let record = Record::new(run).text("name", method.name).number("line", method.line).number("arity", method.arity).flag("inherited", method.inherited);
        let record = record.with("fn", |line| at(line, &self.places.function(method.function)));
        match &method.signature {
            Some(signature) => record.with("sig", |line| signature_of(run, signature).write(line)),
            None => record,
        }
    }
}

fn signature_of<'r, 'm>(run: &'r Run<'m>, signature: &MethodSignature) -> Record<'r, 'm> {
    let param = |line: &mut Writer, param: &Option<Text>| match param {
        Some(param) => line.text(run.texts.get(*param)),
        None => line.null(),
    };
    let record = Record::new(run).file("file", signature.file).text_or_null("result", signature.result);
    let record = record.with("typeParameters", |line| texts(run, line, signature.type_parameters.iter().copied()));
    record.with("params", |line| list(line, &signature.params, param))
}

pub(super) fn answer(cx: Cx, question: &str, asked: Asked) -> Option<Res<String>> {
    let Cx { run, tables, .. } = cx;
    let twins = &tables.arity_twins;
    let name = |at| run.texts.keep(asked.text(at));
    Some(match question {
        "arityTwins.has" => twins.has(name(0)).map(|has| has.to_string()),
        "arityTwins.named" => {
            let at = asked.file_or_none(3).map(|from| (from, asked.number_or_none(4)));
            twins.named(cx, name(0), asked.file(1), asked.text_or_none(2), at).map(|found| match found {
                Some(found) => super::lines::json(|line| Record::new(run).file("typeFile", found.file).text("typeName", found.name).write(line)),
                None => "null".to_string(),
            })
        }
        "arityTwins.together" => twins.together(cx, name(0), asked.file(1), asked.file(2)).map(|together| together.to_string()),
        "supertypes.fileOf" => {
            let file = asked.file(0);
            let class = asked.number_or_none(1).map(|place| run.analysis(file).classes.id(place).expect("a class of the file"));
            let found = tables.supertypes.file_of(cx, file, class, asked.text(2));
            found.map(|found| told(found, |file| super::lines::json(|line| line.text(run.path(file)))))
        }
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use crate::tests::{with_tables, Given};
    use crate::{answer, table_lines, Implementation, InterfaceEntry, InterfaceMethod, MethodPlace, MethodSignature, Stop, TypeRef};
    use link_api::NumberTable;

    const SIDE: &str = r#""classes":[{"name":"Side","line":1,"methods":[{"name":"play","line":2}]},{"name":"Club","line":5}]"#;

    #[test]
    fn an_interface_has_its_methods_and_what_implements_and_extends_it() {
        let add = |run: &link_api::Run, tables: &mut crate::Tables| {
            let [side, club, home, play, int] = ["Side", "Club", "Home", "play", "int"].map(|name| run.texts.keep(name));
            let (file, classes) = (run.files()[0].file_path, run.files()[0].classes);
            let empty =
                |name| InterfaceEntry { name, file, declaration: None, structural: false, methods: vec![], impls: vec![], extended_by: vec![], over: None };
            let mut played = NumberTable::default();
            played.set(play, MethodPlace { name: play, line: 6 });
            let methods = tables.interfaces.add_methods(played);
            let first = tables.interfaces.set(file, side, empty(side));
            let over = Some(TypeRef { name: side, file });
            let second = tables.interfaces.set(file, home, InterfaceEntry { over, extended_by: vec![first], ..empty(home) });
            let signature = MethodSignature { params: vec![Some(int), None], result: None, file, type_parameters: vec![] };
            let declaration = classes.id(0);
            let function = declaration.unwrap().of(run.model()).methods.id(0).unwrap();
            *tables.interfaces.at_mut(first) = InterfaceEntry {
                declaration,
                structural: true,
                methods: vec![InterfaceMethod { name: play, line: 2, arity: Some(2), signature: Some(signature), function, inherited: false }],
                impls: vec![Implementation { class: club, twin_key: None, file, methods }],
                extended_by: vec![second],
                ..empty(side)
            };
        };
        with_tables(Given { files: &[("side.go", SIDE)], ..Given::default() }, add, |cx| {
            let method = concat!(
                r#"{"arity":2,"fn":{"$at":"0.classes.0.methods.0"},"line":2,"name":"play","#,
                r#""sig":{"file":"side.go","params":["int",null],"result":null,"typeParameters":[]}}"#
            );
            let side = concat!(
                r#"["side.go\u0000Side",{"declaration":{"$at":"0.classes.0"},"extendedBy":[{"$entry":"side.go\u0000Home"}],"#,
                r#""impls":[{"classFile":"side.go","className":"Club","methods":{"$map":[["play",{"line":6,"name":"play"}]]}}],"#
            );
            let side = format!(r#"{side}"interfaceFile":"side.go","interfaceName":"Side","methods":[{method}],"structural":true}}]"#);
            let home = concat!(
                r#"["side.go\u0000Home",{"extendedBy":[{"$entry":"side.go\u0000Side"}],"impls":[],"interfaceFile":"side.go","interfaceName":"Home","#,
                r#""methods":[],"over":{"file":"side.go","name":"Side"}}]"#
            );
            assert_eq!(table_lines(cx, "interfaceImplMap").unwrap().lines().collect::<Vec<_>>(), [side.as_str(), home]);
        });
    }

    #[test]
    fn what_is_left_out_of_a_question_is_no_text() {
        with_tables(
            Given { files: &[("side.go", SIDE)], ..Given::default() },
            |_, _| (),
            |cx| {
                let twins = answer(cx, "arityTwins.named", &[Some("Side"), Some("side.go"), None, None, None]);
                assert_eq!(twins, Some(Err(Stop::Outside(("arity-twins", 143)))));
                let supertype = answer(cx, "supertypes.fileOf", &[Some("side.go"), Some("1"), Some("Side")]);
                assert_eq!(supertype, Some(Err(Stop::Outside(("written-supertypes", 73)))));
            },
        );
    }
}
