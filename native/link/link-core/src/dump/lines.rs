//! What a line is made of, as `src/core/linker-tables.ts` spells it.

use crate::ByFamily;
use link_api::{NumberTable, Run, Text};
use model::{ClassInfo, FileId, FunctionInfo, Id, Kind, List, Model, Value, Writer};

/// A line of a Map: the key and what `value` writes.
pub(super) fn pair(key: &str, value: impl FnOnce(&mut Writer)) -> String {
    alone(|line| {
        line.open(Kind::List);
        line.item();
        line.text(key);
        line.item();
        value(line);
        line.close(Kind::List);
    })
}

/// A line of a Set, or of a list.
pub(super) fn alone(value: impl FnOnce(&mut Writer)) -> String {
    let mut line = json(value);
    line.push('\n');
    line
}

pub(super) fn json(value: impl FnOnce(&mut Writer)) -> String {
    let mut text = Writer::default();
    value(&mut text);
    text.finish()
}

pub(super) fn list<T>(line: &mut Writer, items: impl IntoIterator<Item = T>, mut value: impl FnMut(&mut Writer, T)) {
    line.open(Kind::List);
    for item in items {
        line.item();
        value(line, item);
    }
    line.close(Kind::List);
}

/// `{"$map": …}`: a Map that stands in a line.
pub(super) fn map<K: AsRef<str>, V>(line: &mut Writer, rows: impl IntoIterator<Item = (K, V)>, mut value: impl FnMut(&mut Writer, V)) {
    line.open(Kind::Object);
    line.key("$map");
    list(line, rows, |line, (key, held)| {
        line.open(Kind::List);
        line.item();
        line.text(key.as_ref());
        line.item();
        value(line, held);
        line.close(Kind::List);
    });
    line.close(Kind::Object);
}

/// `{"$at": …}`: a record of the input, by its place.
pub(super) fn at(line: &mut Writer, place: &str) {
    line.open(Kind::Object);
    line.key("$at");
    line.text(place);
    line.close(Kind::Object);
}

/// A class of the file, by its place in the input.
pub(super) fn class_at(run: &Run, line: &mut Writer, file: FileId, class: Id<ClassInfo>) {
    let place = run.analysis(file).classes.place_of(class).expect("a class of the file");
    at(line, &format!("{}.classes.{place}", file.index()));
}

/// `{"$entry": …}`: an entry of the table within another one, by the first key that it stands under.
pub(super) fn entry(line: &mut Writer, key: &str) {
    line.open(Kind::Object);
    line.key("$entry");
    line.text(key);
    line.close(Kind::Object);
}

pub(super) fn texts(run: &Run, line: &mut Writer, names: impl IntoIterator<Item = Text>) {
    list(line, names, |line, name| line.text(run.texts.get(name)));
}

pub(super) fn files(run: &Run, line: &mut Writer, files: &[FileId]) {
    list(line, files, |line, file| line.text(run.path(*file)));
}

/// The key of what a file holds under a name.
pub(super) fn in_file(run: &Run, file: FileId, name: Text) -> String {
    format!("{}\0{}", run.path(file), run.texts.get(name))
}

/// A line for each name with its files.
pub(super) fn files_by_text(run: &Run, table: &NumberTable<Text, Vec<FileId>>) -> String {
    table.rows().iter().map(|(name, found)| pair(run.texts.get(*name), |line| files(run, line, found))).collect()
}

/// An object while its fields are collected, in any order: they are written in the order of the alphabet. A field without
/// a value is left out. One that is given twice holds the later value.
pub struct Record<'r, 'm> {
    run: &'r Run<'m>,
    fields: Vec<(String, String)>,
}

impl<'r, 'm> Record<'r, 'm> {
    pub(super) fn new(run: &'r Run<'m>) -> Self {
        Record { run, fields: Vec::new() }
    }

    /// The fields of an object that is written already.
    pub(super) fn told(run: &'r Run<'m>, object: &str) -> Self {
        Record { run, fields: fields(object) }
    }

    /// The fields that a record of the input has.
    pub(super) fn of(run: &'r Run<'m>, record: &impl Value<Model>) -> Self {
        Record::told(run, &json(|line| record.write(line, run.model())))
    }

    pub(super) fn with(mut self, key: &str, value: impl FnOnce(&mut Writer)) -> Self {
        self.fields.retain(|(known, _)| known != key);
        self.fields.push((key.to_string(), json(value)));
        self
    }

    fn maybe<T>(self, key: &str, value: Option<T>, write: impl FnOnce(&mut Writer, T)) -> Self {
        match value {
            Some(value) => self.with(key, |line| write(line, value)),
            None => self,
        }
    }

    pub(super) fn text(self, key: &str, value: impl Into<Option<Text>>) -> Self {
        let run = self.run;
        self.maybe(key, value.into(), |line, value| line.text(run.texts.get(value)))
    }

    pub(super) fn text_or_null(self, key: &str, value: Option<Text>) -> Self {
        match value {
            Some(value) => self.text(key, value),
            None => self.with(key, Writer::null),
        }
    }

    pub(super) fn file(self, key: &str, value: impl Into<Option<FileId>>) -> Self {
        let run = self.run;
        self.maybe(key, value.into(), |line, value| line.text(run.path(value)))
    }

    pub(super) fn file_or_null(self, key: &str, value: Option<FileId>) -> Self {
        match value {
            Some(value) => self.file(key, value),
            None => self.with(key, Writer::null),
        }
    }

    pub(super) fn number(self, key: &str, value: impl Into<Option<u32>>) -> Self {
        self.maybe(key, value.into(), |line, value| line.whole(i64::from(value)))
    }

    /// Written where it is said, `false` too.
    pub(super) fn said(self, key: &str, value: impl Into<Option<bool>>) -> Self {
        self.maybe(key, value.into(), Writer::boolean)
    }

    /// Written only where it is `true`, as the TypeScript sets it.
    pub(super) fn flag(self, key: &str, value: bool) -> Self {
        self.said(key, value.then_some(true))
    }

    pub(super) fn write(mut self, line: &mut Writer) {
        self.fields.sort();
        line.open(Kind::Object);
        for (key, value) in &self.fields {
            line.key(key);
            line.json(value);
        }
        line.close(Kind::Object);
    }
}

/// The entry of a name for the whole project, with those of the language families where it has several.
pub(super) fn by_family<'r, 'm, E>(run: &'r Run<'m>, entry: &ByFamily<E>, record: impl Fn(&E) -> Record<'r, 'm>) -> Record<'r, 'm> {
    let all = record(&entry.all);
    if entry.families.is_empty() {
        return all;
    }
    let families = entry.families.iter().map(|(family, entry)| (run.texts.get(*family), entry));
    all.with("byFamily", |line| map(line, families, |line, entry| record(entry).write(line)))
}

/// The fields of an object, whose names hold no escapes, each value with its keys in order.
fn fields(object: &str) -> Vec<(String, String)> {
    let field = |part: &str| {
        let (key, value) = part[1..].split_once("\":").expect("a key and its value");
        (key.to_string(), in_order(value))
    };
    parts(object).into_iter().map(field).collect()
}

/// The same JSON with the keys of every object in the order of the alphabet.
fn in_order(value: &str) -> String {
    match value.as_bytes()[0] {
        b'{' => {
            let mut fields = fields(value);
            fields.sort();
            let fields: Vec<String> = fields.iter().map(|(key, value)| format!("\"{key}\":{value}")).collect();
            format!("{{{}}}", fields.join(","))
        }
        b'[' => format!("[{}]", parts(value).into_iter().map(in_order).collect::<Vec<_>>().join(",")),
        _ => value.to_string(),
    }
}

/// What the commas of a list or an object part.
fn parts(holder: &str) -> Vec<&str> {
    let inner = &holder[1..holder.len() - 1];
    let (mut parts, mut from, mut depth, mut quoted, mut escaped) = (Vec::new(), 0, 0, false, false);
    for (at, byte) in inner.bytes().enumerate() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' => escaped = true,
            b'"' => quoted = !quoted,
            _ if quoted => {}
            b'[' | b'{' => depth += 1,
            b']' | b'}' => depth -= 1,
            b',' if depth == 0 => {
                parts.push(&inner[from..at]);
                from = at + 1;
            }
            _ => {}
        }
    }
    if !inner.is_empty() {
        parts.push(&inner[from..]);
    }
    parts
}

/// Where the lists of classes and functions begin that the files hold, each with the place of its first record but for the
/// number: a record is told by the list that it stands in.
pub(super) struct Places {
    classes: Vec<Held>,
    functions: Vec<Held>,
}

struct Held {
    from: usize,
    count: usize,
    list: String,
}

impl Places {
    pub(super) fn of(run: &Run) -> Self {
        let mut places = Places { classes: Vec::new(), functions: Vec::new() };
        for file in run.files() {
            let at = file.file_path.index();
            hold(&mut places.functions, file.functions, || format!("{at}.functions"));
            hold(&mut places.classes, file.classes, || format!("{at}.classes"));
            for (n, class) in file.classes.of(run.model()).iter().enumerate() {
                hold(&mut places.functions, class.methods, || format!("{at}.classes.{n}.methods"));
            }
        }
        places.classes.sort_by_key(|list| list.from);
        places.functions.sort_by_key(|list| list.from);
        places
    }

    pub(super) fn class(&self, class: Id<ClassInfo>) -> String {
        place(&self.classes, class.index())
    }

    /// A function of a file or a method of one of its classes.
    pub(super) fn function(&self, function: Id<FunctionInfo>) -> String {
        place(&self.functions, function.index())
    }
}

fn hold<T>(lists: &mut Vec<Held>, records: List<T>, list: impl FnOnce() -> String) {
    if let Some(first) = records.id(0) {
        lists.push(Held { from: first.index(), count: records.len(), list: list() });
    }
}

fn place(lists: &[Held], record: usize) -> String {
    let after = lists.partition_point(|list| list.from <= record);
    let held = lists[..after].last().filter(|list| record < list.from + list.count).expect("a record of the files");
    format!("{}.{}", held.list, record - held.from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    const FILES: &str = concat!(
        r#"[{"filePath":"club.go","language":"go","functions":[{"name":"mow"}],"classes":[{"name":"Club"},{"name":"Kit","methods":[{"name":"wash"},{"name":"fold"}]}],"#,
        r#""diBindings":[{"service":"Kit","implementation":"HomeKit","line":4,"via":"bind","conditional":{"profiles":["a,\"b","{"],"condition":"Home"}}]},"#,
        r#"{"filePath":"pitch.go","language":"go","functions":[{"name":"mow"},{"name":"roll"}]}]"#
    );

    #[test]
    fn the_fields_of_a_record_are_sorted_and_an_absent_one_is_left_out() {
        with_facts(FILES, NO_FACTS, |run| {
            let club = run.texts.keep("Club");
            let record = Record::new(run)
                .text("written", None)
                .text("name", club)
                .file_or_null("file", None)
                .number("arity", 0)
                .flag("library", false)
                .said("container", false);
            assert_eq!(json(|line| record.write(line)), r#"{"arity":0,"container":false,"file":null,"name":"Club"}"#);
        });
    }

    #[test]
    fn a_record_of_the_input_is_told_with_sorted_keys_and_a_changed_field() {
        with_facts(FILES, NO_FACTS, |run| {
            let binding = &run.files()[0].di_bindings(run.model()).expect("a binding").of(run.model())[0];
            let record = Record::of(run, binding).text("service", run.texts.keep("Badge"));
            let told = r#"{"conditional":{"condition":"Home","profiles":["a,\"b","{"]},"implementation":"HomeKit","line":4,"service":"Badge","via":"bind"}"#;
            assert_eq!(json(|line| record.write(line)), told);
        });
    }

    #[test]
    fn a_map_and_an_entry_have_forms_of_their_own() {
        let told = json(|line| map(line, [("home", 1), ("away", 2)], |line, count| line.whole(count)));
        assert_eq!(told, r#"{"$map":[["home",1],["away",2]]}"#);
        assert_eq!(pair("home", |line| entry(line, "away")), "[\"home\",{\"$entry\":\"away\"}]\n");
        assert_eq!(alone(|line| line.text("home")), "\"home\"\n");
    }

    #[test]
    fn a_function_and_a_class_are_told_by_the_first_list_that_holds_them() {
        with_facts(FILES, NO_FACTS, |run| {
            let places = Places::of(run);
            let (club, pitch) = (&run.files()[0], &run.files()[1]);
            let kit = club.classes.id(1).unwrap();
            assert_eq!(places.class(kit), "0.classes.1");
            let functions = [club.functions.id(0), kit.of(run.model()).methods.id(1), pitch.functions.id(1)];
            assert_eq!(functions.map(|function| places.function(function.unwrap())), ["0.functions.0", "0.classes.1.methods.1", "1.functions.1"]);
        });
    }
}
