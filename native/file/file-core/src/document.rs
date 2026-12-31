//! A document in YAML or JSON as a tree of keys, lists and texts, each with its line. It is what a description of an
//! interface, of a deployment or of a template is read from, and no whole YAML: a text of several lines and a reference to
//! another place of the file say nothing here.

use std::borrow::Cow;

use js_regex::units;
use lookup::LookupMap;
use model::{array_index, is_space, number, trim, trim_end, trim_start, Kind, Read, Reader};

use crate::lines::Line;
use crate::source::MAX_READ_LINE;
use crate::spec::Reading;

/// A document. Its first node is the root.
// port: src/extractors/shared/spec-document.ts#newSpecNode@a41b96d609f3
pub struct Document<'t>(Vec<Held<'t>>);

/// Lists and objects that lie in one another in a document that is read. TypeScript goes on until its stack is full: beyond
/// 10,000 in a worker, so there it reads all that is read here and what is deeper. On the main thread, whose stack is
/// smaller, that is at 2,500 to 7,000, by what they are: a document can be read here of which TypeScript reads nothing (in
/// JSON) or at which it fails (in YAML).
const DEEPEST: usize = 5000;

/// More of them lie in one another than that.
#[derive(Debug)]
pub struct TooDeep;

#[derive(Default)]
struct Held<'t> {
    value: Option<Cow<'t, str>>,
    line: u32,
    children: Children<'t>,
    items: Option<Vec<u32>>,
}

/// What stands behind the keys of a node, in the order in which each key came first.
#[derive(Default)]
struct Children<'t> {
    rows: Vec<(Cow<'t, str>, u32)>,
    /// Where each key stands, once there are many.
    at: Option<Box<LookupMap<Cow<'t, str>, u32>>>,
}

/// So many keys are looked through one after the other.
const FEW: usize = 16;

impl<'t> Children<'t> {
    fn place(&self, key: &str) -> Option<usize> {
        match &self.at {
            Some(at) => at.get(key).map(|place| *place as usize),
            None => self.rows.iter().position(|row| row.0 == key),
        }
    }

    /// Puts a node behind a key. One that is there keeps its place and gets the new node.
    fn set(&mut self, key: Cow<'t, str>, node: u32) {
        if let Some(place) = self.place(&key) {
            self.rows[place].1 = node;
            return;
        }
        if let Some(at) = &mut self.at {
            at.insert(key.clone(), self.rows.len() as u32);
        }
        self.rows.push((key, node));
        if self.rows.len() == FEW + 1 {
            self.list();
        }
    }

    fn list(&mut self) {
        let mut at = LookupMap::new();
        for (place, row) in self.rows.iter().enumerate() {
            at.insert(row.0.clone(), place as u32);
        }
        self.at = Some(Box::new(at));
    }

    /// Puts the keys that are whole numbers first, by their size, as an object of JavaScript has them.
    fn sort_numbers(&mut self) {
        if self.rows.iter().all(|row| array_index(&row.0).is_none()) {
            return;
        }
        self.rows.sort_by_key(|row| array_index(&row.0).map_or((1, 0), |index| (0, index)));
        if self.at.is_some() {
            self.list();
        }
    }
}

/// A place of a document.
#[derive(Clone, Copy)]
pub struct Node<'d> {
    nodes: &'d [Held<'d>],
    at: u32,
}

/// The same place, whatever stands there.
impl PartialEq for Node<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.at == other.at
    }
}

impl<'d> Node<'d> {
    fn held(&self) -> &'d Held<'d> {
        &self.nodes[self.at as usize]
    }

    fn of(&self, at: u32) -> Node<'d> {
        Node { nodes: self.nodes, at }
    }

    /// The text that stands there, where it is neither a list nor an object.
    pub fn value(&self) -> Option<&'d str> {
        self.held().value.as_deref()
    }

    /// From 1.
    pub fn line(&self) -> u32 {
        self.held().line
    }

    /// What stands behind a key.
    pub fn get(&self, key: &str) -> Option<Node<'d>> {
        let children = &self.held().children;
        children.place(key).map(|place| self.of(children.rows[place].1))
    }

    /// The text behind a key.
    pub fn text(&self, key: &str) -> Option<&'d str> {
        self.get(key)?.value()
    }

    /// The text behind a key, unless it is empty.
    pub fn said(&self, key: &str) -> Option<&'d str> {
        self.text(key).filter(|text| !text.is_empty())
    }

    /// The keys and what stands behind them.
    pub fn children(&self) -> impl ExactSizeIterator<Item = (&'d str, Node<'d>)> {
        let node = *self;
        self.held().children.rows.iter().map(move |(key, at)| (&**key, node.of(*at)))
    }

    /// The items of a list, or nothing where there is none.
    pub fn list(&self) -> Option<impl ExactSizeIterator<Item = Node<'d>>> {
        let node = *self;
        self.held().items.as_ref().map(|items| items.iter().map(move |at| node.of(*at)))
    }

    /// The items of a list. Where there is none, there are no items.
    pub fn items(&self) -> impl Iterator<Item = Node<'d>> {
        self.list().into_iter().flatten()
    }
}

impl<'t> Document<'t> {
    /// Reads the lines of a file. A text that begins with `{` is JSON, and a broken one says nothing.
    // port: src/extractors/shared/spec-document.ts#parseSpecDocument@f328dd66a11d
    pub fn read(reading: &'t Reading) -> Result<Document<'t>, TooDeep> {
        let lines = reading.lines;
        if lines.iter().find(|line| !line.is_blank()).map_or(0, Line::first) != b'{' {
            return Document::yaml(lines);
        }
        match Document::json(reading.whole()) {
            Ok(read) => read.map(|document| document.placed(lines)),
            Err(_) => Ok(Document::empty()),
        }
    }

    pub fn root(&self) -> Node<'_> {
        Node { nodes: &self.0, at: 0 }
    }

    fn empty() -> Document<'t> {
        Document(vec![Held { line: 1, ..Held::default() }])
    }

    fn add(&mut self, line: u32) -> u32 {
        self.0.push(Held { line, ..Held::default() });
        self.0.len() as u32 - 1
    }

    fn at(&mut self, node: u32) -> &mut Held<'t> {
        &mut self.0[node as usize]
    }

    /// The `$ref` of an item is one of its list too, the first one that there is.
    // port: src/extractors/shared/spec-document.ts#surfaceRef@b772fb99b295
    fn surface_ref(&mut self, list: u32, item: u32) {
        const KEY: &str = "$ref";
        let item = &self.0[item as usize].children;
        let Some(node) = item.place(KEY).map(|place| item.rows[place].1) else { return };
        let list = &mut self.at(list).children;
        if list.place(KEY).is_none() {
            list.set(Cow::Borrowed(KEY), node);
        }
    }

    // port: src/extractors/shared/spec-document.ts#fromJson@7fe93397cbfb
    fn json(text: &'t str) -> Read<Result<Document<'t>, TooDeep>> {
        let mut reader = Reader::foreign(text);
        let mut document = Document::empty();
        reader.open(Kind::Object)?;
        let mut open = vec![(0, Kind::Object)];
        while let Some(&(node, kind)) = open.last() {
            if !reader.more(kind)? {
                open.pop();
                document.at(node).children.sort_numbers();
                if let Some(&(list, Kind::List)) = open.last() {
                    document.surface_ref(list, node);
                }
                continue;
            }
            let child = document.add(0);
            if kind == Kind::Object {
                let key = reader.key()?;
                if is_read(&key) {
                    document.at(node).children.set(key, child);
                }
            } else {
                document.at(node).items.get_or_insert_default().push(child);
            }
            let kind = reader.kind()?;
            document.at(child).value = match kind {
                Kind::Text => Some(reader.text()?).filter(|text| is_read(text)),
                Kind::Number => Some(match reader.any_number()? {
                    value if value.is_finite() => number(value).into(),
                    value => if value > 0.0 { "Infinity" } else { "-Infinity" }.into(),
                }),
                Kind::Boolean => Some(if reader.boolean()? { "true" } else { "false" }.into()),
                Kind::Null => {
                    reader.null()?;
                    None
                }
                Kind::Object | Kind::List => {
                    if open.len() == DEEPEST {
                        return Ok(Err(TooDeep));
                    }
                    reader.open(kind)?;
                    if kind == Kind::List {
                        document.at(child).items = Some(Vec::new());
                    }
                    open.push((child, kind));
                    None
                }
            };
        }
        reader.end()?;
        Ok(Ok(document))
    }

    /// Gives each node of a text in JSON its line: the first one, from that of the node around it on, that holds its key in
    /// quotes. An item is on the line of its list. The key can stand there as a text or between two others as well.
    // port: src/extractors/shared/spec-document.ts#KeyLines.constructor@f2c65b27cdb5
    // port: src/extractors/shared/spec-document.ts#KeyLines.find@521cbf729502
    fn placed(mut self, lines: &[Line]) -> Document<'t> {
        // A key is found as what stands between two quotes that follow each other, up to its own first quote.
        let head = |key: &str| key.find('"').unwrap_or(key.len());
        let mut numbers: LookupMap<&str, usize> = LookupMap::new();
        let mut longest = 0;
        for (key, _) in self.0.iter().flat_map(|node| &node.children.rows) {
            let key = &key[..head(key)];
            longest = longest.max(key.len());
            let next = numbers.len();
            numbers.entry(key).or_insert(next);
        }
        let mut rows: Vec<Vec<u32>> = vec![Vec::new(); numbers.len()];
        for (row, line) in (1..).zip(lines) {
            let mut from = None;
            for (at, _) in line.text.match_indices('"') {
                let known = from.filter(|from| at - from <= longest).and_then(|from| numbers.get(&line.text[from..at]));
                if let Some(rows) = known.map(|number| &mut rows[*number]) {
                    if rows.last() != Some(&row) {
                        rows.push(row);
                    }
                }
                from = Some(at + 1);
            }
        }
        let find = |key: &str, from: u32| {
            let head = head(key);
            let rows = numbers.get(&key[..head]).map_or(&[][..], |number| &rows[*number]);
            let mut rows = rows[rows.partition_point(|row| *row < from)..].iter().copied();
            let found = if head == key.len() {
                rows.next()
            } else {
                let quoted = format!("\"{key}\"");
                rows.find(|row| lines[*row as usize - 1].text.contains(&quoted))
            };
            found.filter(|_| !key.is_empty()).unwrap_or(from)
        };
        // A node comes behind the one around it. A `$ref` that stands behind its list as well comes to its own place last.
        let mut of_node = vec![1; self.0.len()];
        for (at, node) in self.0.iter().enumerate() {
            let from = of_node[at];
            node.children.rows.iter().for_each(|(key, child)| of_node[*child as usize] = find(key, from));
            node.items.iter().flatten().for_each(|item| of_node[*item as usize] = from);
        }
        self.0.iter_mut().zip(of_node).for_each(|(node, line)| node.line = line);
        self
    }

    // port: src/extractors/shared/spec-document.ts#parseYaml@5358746ab345
    fn yaml(lines: &'t [Line<'t>]) -> Result<Document<'t>, TooDeep> {
        let mut document = Document::empty();
        // The nodes that the line lies in, each with the column it begins at, and whether it is an item of a list.
        let mut open: Vec<(usize, u32, bool)> = Vec::new();
        let last = |open: &[(usize, u32, bool)]| open.last().map_or(0, |open| open.1);
        for (row, line) in (1..).zip(lines) {
            if line.is_blank() || line.first() == b'#' {
                continue;
            }
            let indent = line.indent();
            if let Some(after) = item(line.trimmed_start()) {
                let text = trim(without_comment(trim_start(after)));
                // An item may begin at the column of the key that it stands behind.
                while open.last().is_some_and(|open| open.0 > indent || (open.0 == indent && open.2)) {
                    open.pop();
                }
                let list = last(&open);
                let item = document.add(row);
                document.at(list).items.get_or_insert_default().push(item);
                open.push((indent, item, true));
                if let Some((key, value)) = flow_key(text) {
                    let child = document.add(row);
                    document.fill(child, value)?;
                    document.at(item).children.set(unquoted(key).into(), child);
                    // The other keys of the item stand at the column of this one.
                    let blanks = after.chars().take_while(|sign| is_space(*sign)).count();
                    open.push((indent + 1 + blanks, child, false));
                } else {
                    document.fill(item, text)?;
                }
                document.surface_ref(list, item);
            } else if let Some((key, value)) = block_key(line.trimmed_start()) {
                while open.last().is_some_and(|open| open.0 >= indent) {
                    open.pop();
                }
                let node = document.add(row);
                document.fill(node, trim(without_comment(value)))?;
                document.at(last(&open)).children.set(unquoted(key).into(), node);
                open.push((indent, node, false));
            }
        }
        Ok(document)
    }

    /// Gives a node what stands on its line: a text, or a list or an object in brackets.
    // port: src/extractors/shared/spec-document.ts#setFlowValue@cae721886ba5
    fn fill(&mut self, node: u32, text: &'t str) -> Result<(), TooDeep> {
        let text = trim(text);
        if !text.starts_with(['[', '{']) {
            self.fill_text(node, text);
            return Ok(());
        }
        let mut steps = vec![Step::Fill(node, text, 0)];
        while let Some(step) = steps.pop() {
            let (node, text, depth) = match step {
                Step::Fill(node, text, depth) => (node, trim(text), depth),
                Step::Surface(list, item) => {
                    self.surface_ref(list, item);
                    continue;
                }
            };
            if depth == DEEPEST {
                return Err(TooDeep);
            }
            let line = self.at(node).line;
            let from = steps.len();
            if let Some(inner) = within(text, '[', ']') {
                self.at(node).items = Some(Vec::new());
                for part in split_flow(inner) {
                    let item = self.add(line);
                    if let Some((key, value)) = flow_key(part) {
                        let child = self.add(line);
                        self.at(item).children.set(unquoted(key).into(), child);
                        steps.push(Step::Fill(child, value, depth + 1));
                    } else if trim_start(part).starts_with(['[', '{']) {
                        steps.push(Step::Fill(item, part, depth + 1));
                    } else {
                        self.at(item).value = Some(unquoted(part).into());
                    }
                    self.at(node).items.get_or_insert_default().push(item);
                    steps.push(Step::Surface(node, item));
                }
                // The first one is the next.
                steps[from..].reverse();
            } else if let Some(inner) = within(text, '{', '}') {
                for (key, value) in split_flow(inner).into_iter().filter_map(flow_key) {
                    let child = self.add(line);
                    self.at(node).children.set(unquoted(key).into(), child);
                    steps.push(Step::Fill(child, value, depth + 1));
                }
            } else {
                self.fill_text(node, text);
            }
        }
        Ok(())
    }

    fn fill_text(&mut self, node: u32, text: &'t str) {
        // The last two say that the text comes on the lines behind.
        if !matches!(text, "" | "|" | ">") {
            self.at(node).value = Some(unquoted(text).into());
        }
    }
}

/// Whether a key or a text in JSON is no longer than a line may be. Nothing that is read of a document is as long, and the
/// patterns that read them are not made for it.
fn is_read(text: &str) -> bool {
    text.len() <= MAX_READ_LINE || units(text) <= MAX_READ_LINE
}

/// What is left to do of a list or an object in brackets.
enum Step<'t> {
    /// Gives the node this text, which lies so deep.
    Fill(u32, &'t str, usize),
    /// Hands the `$ref` of an item on to its list.
    Surface(u32, u32),
}

fn within(text: &str, open: char, close: char) -> Option<&str> {
    text.strip_prefix(open)?.strip_suffix(close)
}

/// The text without the quotes around it.
// port: src/extractors/shared/spec-document.ts#stripQuotes@da567a30c5e3
fn unquoted(text: &str) -> &str {
    let text = trim(text);
    within(text, '"', '"').or_else(|| within(text, '\'', '\'')).unwrap_or(text)
}

/// The parts of a list or an object in brackets, each up to a comma that stands in no brackets and no quotes of its own. Not
/// `split_top_level`: a document can be one long line, and this goes through it by its bytes in a third of the time.
// port: src/extractors/shared/spec-document.ts#splitFlow@aaf39268b0e6
fn split_flow(inner: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let (mut depth, mut quote, mut from) = (0i64, None, 0);
    for (at, byte) in inner.bytes().enumerate() {
        if quote.is_some() {
            if quote == Some(byte) {
                quote = None;
            }
            continue;
        }
        match byte {
            b'"' | b'\'' => quote = Some(byte),
            b'[' | b'{' => depth += 1,
            b']' | b'}' => depth -= 1,
            b',' if depth == 0 => {
                parts.push(&inner[from..at]);
                from = at + 1;
            }
            _ => {}
        }
    }
    if !trim(&inner[from..]).is_empty() {
        parts.push(&inner[from..]);
    }
    parts
}

/// The value without the comment behind it, which begins at a `#` with white space before it.
fn without_comment(value: &str) -> &str {
    let mut signs = value.match_indices('#').map(|(at, _)| &value[..at]);
    signs.find(|before| before.ends_with(is_space)).map_or(value, trim_end)
}

/// What stands behind a `-` that begins an item of a list. The text has no white space before it.
fn item(text: &str) -> Option<&str> {
    let after = text.strip_prefix('-')?;
    ((after.is_empty() || after.starts_with(is_space)) && has_one_line(trim_start(after))).then_some(after)
}

/// Whether a `.` takes every sign of the text. A line of a file can hold two that end a line of a pattern.
fn has_one_line(text: &str) -> bool {
    !text.contains(['\u{2028}', '\u{2029}'])
}

/// Where the quotes at the start of a text are closed again. In double ones a `\` takes the sign behind it.
fn quotes_end(text: &str, takes: fn(&str) -> bool) -> Option<usize> {
    let mut signs = text.char_indices();
    match signs.next()?.1 {
        '\'' => signs.find(|(_, sign)| *sign == '\'').map(|(at, _)| at + 1),
        '"' => loop {
            match signs.next()? {
                (at, '"') => return Some(at + 1),
                (_, '\\') if !takes(signs.next()?.1.encode_utf8(&mut [0; 4])) => return None,
                _ => {}
            }
        },
        _ => None,
    }
}

/// The value behind the colon at a place, where white space or nothing comes behind that. It begins with no white space.
fn value_behind(text: &str, colon: usize) -> Option<&str> {
    let after = text[colon..].strip_prefix(':')?;
    (after.is_empty() || after.starts_with(is_space)).then(|| trim_start(after))
}

/// Splits a text at the colon behind the quotes that end at a place.
fn quoted_key(text: &str, end: usize) -> Option<(&str, &str)> {
    let colon = text.len() - trim_start(&text[end..]).len();
    Some((&text[..end], value_behind(text, colon)?))
}

/// `key: value` of a line, from the key on. The key can hold a colon with something behind it: `Kit::Size`.
fn block_key(text: &str) -> Option<(&str, &str)> {
    let quoted = quotes_end(text, has_one_line).and_then(|end| quoted_key(text, end)).filter(|(_, value)| has_one_line(value));
    quoted.or_else(|| {
        if text.starts_with(':') {
            return None;
        }
        let mut split = text.match_indices(':').filter_map(|(colon, _)| Some((trim_end(&text[..colon]), value_behind(text, colon)?)));
        split.next().filter(|(_, value)| has_one_line(value))
    })
}

/// `key: value` in brackets, where the key holds no colon.
fn flow_key(part: &str) -> Option<(&str, &str)> {
    let text = trim_start(part);
    let quoted = quotes_end(text, |_| true).and_then(|end| quoted_key(text, end));
    quoted.or_else(|| {
        let colon = text.find(':').filter(|_| !text.starts_with([':', '[', ']', '{', '}', ',']))?;
        Some((trim_end(&text[..colon]), value_behind(text, colon)?))
    })
}

#[cfg(test)]
mod tests {
    use js_regex::js_regex;

    use super::*;
    use crate::pieces::each_text;

    /// The tree of a text, each node as `line value {key: node} [item]`.
    fn tree(text: &str) -> String {
        fn show(node: Node, out: &mut String) {
            out.push_str(&node.line().to_string());
            node.value().iter().for_each(|value| out.extend([" ", value]));
            if node.children().len() > 0 {
                out.push_str(" {");
                for (at, (key, child)) in node.children().enumerate() {
                    out.push_str(if at > 0 { ", " } else { "" });
                    out.extend([key, ": "]);
                    show(child, out);
                }
                out.push('}');
            }
            if let Some(items) = node.list() {
                out.push_str(" [");
                for (at, item) in items.enumerate() {
                    out.push_str(if at > 0 { ", " } else { "" });
                    show(item, out);
                }
                out.push(']');
            }
        }
        let lines: Vec<Line> = text.split('\n').map(Line::new).collect();
        let reading = Reading::new("kit", text, &lines, &[]);
        let document = Document::read(&reading).unwrap();
        let mut out = String::new();
        show(document.root(), &mut out);
        out
    }

    #[test]
    fn yaml_is_read_by_its_columns() {
        assert_eq!(
            tree("club:\n  name: Rovers # home\n  kits:\n  - home\n  - 'away'\n\n  # none\n  goals: 3"),
            "1 {club: 1 {name: 2 Rovers, kits: 3 [4 home, 5 away], goals: 8 3}}"
        );
        assert_eq!(tree("- name: Rovers\n  kit: red\n-\n  name: City\n- - a"), "1 [1 {name: 1 Rovers, kit: 2 red}, 3 {name: 4 City}, 5 - a]");
        assert_eq!(tree("a: 1\nb: 2\na: 3"), "1 {a: 3 3, b: 2 2}");
        assert_eq!(tree("a: |\n  text: here\n\"b: c\" : x:y\nKit::Size: #no\n: d"), "1 {a: 1 {text: 2 here}, b: c: 3 x:y, Kit::Size: 4 #no}");
        // A key of an item is at its own column, and white space is counted in characters.
        assert_eq!(tree("a:\n\u{2003}\u{2003}-   b: 1\n\t\t\t\t\t\tc: 2\n\t\t\t\t\t\t\td: 3"), "1 {a: 1 [2 {b: 2 1, c: 3 2 {d: 4 3}}]}");
    }

    #[test]
    fn brackets_hold_lists_and_objects() {
        assert_eq!(tree("a: [b, 'c, d', { e: f, g: [h] }, [i], j: k, ]"), "1 {a: 1 [1 b, 1 c, d, 1 {e: 1 f, g: 1 [1 h]}, 1 [1 i], 1 {j: 1 k}]}");
        assert_eq!(tree("a: {b: c, d, 'e': \"\", f: []}"), "1 {a: 1 {b: 1 c, e: 1 , f: 1 []}}");
        assert_eq!(tree("a: [], b"), "1 {a: 1 [], b}");
        // The first `$ref` of the items is one of the list too.
        assert_eq!(tree("a: [b, [{ $ref: c }], $ref: d]"), "1 {a: 1 {$ref: 1 c} [1 b, 1 {$ref: 1 c} [1 {$ref: 1 c}], 1 {$ref: 1 d}]}");
        assert_eq!(tree("a:\n  - $ref: c\n  - $ref: d"), "1 {a: 1 {$ref: 2 c} [2 {$ref: 2 c}, 3 {$ref: 3 d}]}");
    }

    #[test]
    fn json_is_read_as_json() {
        assert_eq!(
            tree("\n{ \"b\": 1.0,\n \"10\": true, \"2\": null,\n \"a\": [\n{ \"$ref\": \"x\" }, \"\\ud83c\\u0041\"],\n \"b\": -1e400 }"),
            "1 {2: 3, 10: 3 true, b: 2 -Infinity, a: 4 {$ref: 5 x} [4 {$ref: 5 x}, 4 \u{fffd}A]}"
        );
        for broken in ["{", "{ a: 1 }", "{ \"a\": 1, }", "{ \"a\": 01 }", "{ \"a\": 1 } b", "{ \"a\": \"\t\" }", "\u{feff}{ \"a\": 1 }"] {
            assert_eq!(tree(broken), "1", "{broken}");
        }
    }

    #[test]
    fn a_key_is_on_the_first_line_that_holds_it_in_quotes() {
        // As a text, between two others, and from the line of the node around it on.
        assert_eq!(
            tree("{ \"a\": \"c\",\n\"b\": { \"c\": 1,\n\"a\": 2 }, \"c\": 3, \"\": {\n\"a\": 4 } }"),
            "1 {a: 1 c, b: 2 {c: 2 1, a: 3 2}, c: 1 3, : 1 {a: 1 4}}"
        );
        assert_eq!(tree("{\n\"a\": 1, \": 1, \": 2 }"), "1 {a: 2 1, : 1, : 2 2}");
        // One that is written with an escape is looked for as what it stands for.
        assert_eq!(tree("{\n\"\\u0061\": 1,\n\"b\\\":\": 2,\n\"b\":\"a\" }"), "1 {a: 4 1, b\":: 4 2, b: 4 a}");
        let clubs: String = (0..40).map(|n| format!("\"club{n}\": [],\n")).collect();
        let tree = tree(&format!("{{ {clubs} \"club7\": 1, \"7\": 2 }}"));
        assert!(tree.starts_with("1 {7: 41 2, club0: 1 [], ") && tree.contains("club7: 8 1, club8: 9 [], "), "{tree}");
    }

    #[test]
    fn what_lies_too_deep_is_not_read() {
        let read = |text: String| Document::read(&Reading::new("kit", &text, &[Line::new(&text)], &[])).is_ok();
        for (open, close) in [("[", "]"), ("[a: ", "]"), ("{b: ", "}")] {
            let text = |deep| format!("a: {}{}", open.repeat(deep), close.repeat(deep));
            assert!(read(text(1000)) && !read(text(DEEPEST + 1)));
        }
        assert!(read(format!("{{ \"a\": {}{} }}", "[".repeat(4999), "]".repeat(4999))));
        assert!(!read(format!("{{ \"a\": {}{} }}", "[".repeat(5000), "]".repeat(5000))));
    }

    const PIECES: [&str; 22] = [" ", " ", ":", ":", ": ", "a", "b", "\"", "\"", "'", "\\", "#", " #", "-", "- ", "[", "]", "{", "}", ",", "\u{2028}", "\u{a0}"];

    #[test]
    fn a_line_is_split_as_its_pattern_splits_it() {
        let mut some = 0;
        each_text(&PIECES, 7, |text| {
            let line = Line::new(text);
            // port: src/extractors/shared/spec-document.ts#parseYaml@5358746ab345
            let key = js_regex!(r#"^(\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s:](?:[^:]|:(?!\s|$))*?)\s*:(?:\s+|$)(.*)$"#).exec(text, 0);
            let key = key.map(|found| (found.get(1).unwrap().len(), found.get(2).unwrap(), found.get(3).unwrap()));
            some += usize::from(key.is_some());
            if !line.is_blank() {
                assert_eq!(block_key(line.trimmed_start()).map(|(key, value)| (line.head(), key, value)), key, "{text:?}");
            }
            let of_item = js_regex!(r"^(\s*)-(?:\s+(.*))?$").exec(text, 0).map(|found| found.get(2).unwrap_or(""));
            assert_eq!(item(line.trimmed_start()).map(trim_start), of_item, "{text:?}");
            assert_eq!(line.first() == b'#', js_regex!(r"^\s*#").test(text), "{text:?}");
            let value = trim_start(text);
            if has_one_line(value) {
                let end = js_regex!(r"\s+#.*$").exec(value, 0).map_or(value.len(), |found| found.start());
                assert_eq!(without_comment(value), &value[..end], "{text:?}");
            }
        });
        assert!(some > 10_000, "{some}");
    }

    #[test]
    fn a_part_in_brackets_is_split_as_its_pattern_splits_it() {
        let mut some = 0;
        each_text(&PIECES, 6, |text| {
            // port: src/extractors/shared/spec-document.ts#FLOW_KEY_RE@ebf8f50a7ccd
            let key = js_regex!(r#"^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^\s:\[\]{},][^:]*?)\s*:(?:\s+(.*))?$"#, "s").exec(text, 0);
            let key = key.map(|found| (found.get(1).unwrap(), found.get(2).unwrap_or("")));
            some += usize::from(key.is_some());
            assert_eq!(flow_key(text), key, "{text:?}");
        });
        assert!(some > 10_000, "{some}");
    }
}
