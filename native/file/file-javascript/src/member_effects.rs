//! What a function does to the fields of objects, and what it throws.
//!
//! A write or a read is told where the text says whose field it is: that of `this`, of a field of `this`, of a parameter or a
//! variable with a stated type, or of a class that is named (`Club.count`). An untyped `match.x = 1` could be any object.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupSet;

use crate::arg_origins::parts_of;
use crate::index::{Index, Skip};
use crate::jsdoc::js_doc_throws;
use crate::records::{FieldRead, FieldWrite, Param, Text, Throw};
use crate::syntax::{fields, kinds, Steps};

/// How many facts of a sort are told of one function.
///
// port: src/extractors/plugins/shared/member-effects-kit.ts#MAX_FACTS@379517d52833
const MAX_FACTS: usize = 40;

#[derive(Default)]
pub struct Effects<'t> {
    pub field_writes: Vec<FieldWrite<'t>>,
    pub throws: Vec<Throw<'t>>,
    pub field_reads: Vec<FieldRead<'t>>,
}

impl<'t> Effects<'t> {
    /// A field that is read is told once, in its first line.
    fn read(&mut self, receiver: Text<'t>, member: &'t str, line: u32) {
        if self.field_reads.len() < MAX_FACTS && !self.field_reads.iter().any(|known| known.receiver == receiver && known.member == member) {
            self.field_reads.push(FieldRead { member: member.into(), receiver, line });
        }
    }

    fn write(&mut self, write: FieldWrite<'t>) {
        if self.field_writes.len() < MAX_FACTS && !self.field_writes.contains(&write) {
            self.field_writes.push(write);
        }
    }

    fn is_empty(&self) -> bool {
        self.field_writes.is_empty() && self.throws.is_empty() && self.field_reads.is_empty()
    }
}

/// One body that is read.
struct Reading<'i, 't> {
    index: &'i Index<'t>,
    /// The names whose type the function states.
    typed: LookupSet<&'i str>,
    /// Whether it makes the object. What it stores in a field then is no change.
    initializer: bool,
    found: Effects<'t>,
}

/// What a body stores in fields, reads of them and throws. An arrow function keeps `this` and the names of the function around it, and
/// so is a part of it; all other functions and classes in the body are left out.
///
// port: src/extractors/plugins/javascript/member-effects.ts#memberEffectsOf@66282ca0c30b
// port: src/extractors/plugins/javascript/member-effects.ts#OWN_SCOPE_BREAKS@ef03f246ff5b
// port: src/extractors/plugins/shared/member-effects-kit.ts#visitOwnScope@fd245cef1543
// port: src/extractors/plugins/shared/member-effects-kit.ts#typedNames@91f7ff5166ef
pub fn member_effects_of<'t>(
    index: &Index<'t>,
    body: Option<Node<'t>>,
    params: &[Param<'t>],
    local_names: &[Text<'t>],
    initializer: bool,
    skip: Skip<'_, 't>,
) -> Option<Effects<'t>> {
    let (k, f) = (kinds(), fields());
    let own = [
        k.function_expression,
        k.function_declaration,
        k.generator_function,
        k.generator_function_declaration,
        k.method_definition,
        k.class_body,
        k.class,
        k.class_declaration,
    ];
    let body = body?;
    let of_params = params.iter().filter(|param| param.of.as_deref().is_some_and(|of| !of.is_empty())).map(|param| &*param.name);
    let typed = local_names.iter().map(|name| &**name).chain(of_params).collect();
    let mut reading = Reading { index, typed, initializer, found: Effects::default() };
    let mut nodes = body.and_below();
    while let Some(node) = nodes.next() {
        if node != body && (node.is_one_of(&own) || (node.is_named() && skip.is_some_and(|skip| skip(node)))) {
            nodes.pass(node);
        } else if node.is(k.member_expression) {
            reading.read(node);
        } else if node.is_one_of(&[k.assignment_expression, k.augmented_assignment_expression]) {
            match node.child(f.left) {
                Some(pattern) if pattern.is_one_of(&[k.object_pattern, k.array_pattern]) => reading.write_pattern(pattern, node),
                target => reading.write(target, node),
            }
        } else if node.is(k.update_expression) {
            reading.write(node.child(f.argument), node);
        } else if node.is(k.throw_statement) && reading.found.throws.len() < MAX_FACTS {
            reading.throw(node);
        }
    }
    Some(reading.found).filter(|found| !found.is_empty())
}

impl<'t> Reading<'_, 't> {
    /// Whose field it is: `this`, `this.<field>`, a name whose type is stated, or a class by its name.
    ///
    // port: src/extractors/plugins/javascript/member-effects.ts#receiverText@6d1504b243f5
    fn receiver(&self, node: Option<Node<'t>>) -> Option<Text<'t>> {
        let (k, f) = (kinds(), fields());
        let node = node?;
        if node.is(k.this) {
            return Some("this".into());
        }
        if node.is(k.identifier) {
            return Some(node.text()).filter(|name| self.typed.contains(*name) || is_class_name(name)).map(Text::Borrowed);
        }
        let field = node.child_of(f.property, k.property_identifier).filter(|_| node.is(k.member_expression))?;
        node.child_of(f.object, k.this).map(|_| ["this.", field.text()].concat().into())
    }

    fn write(&mut self, target: Option<Node<'t>>, at: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(target) = target.filter(|target| !self.initializer && target.is(k.member_expression)) else { return };
        let Some(member) = target.child_of(f.property, k.property_identifier) else { return };
        let Some(receiver) = self.receiver(target.child(f.object)) else { return };
        // `Club.score = 1` is a field of the class itself.
        let is_static = is_class_name(&receiver) && !self.typed.contains(&*receiver);
        let (receiver, class) = if is_static { ("".into(), Some(receiver)) } else { (receiver, None) };
        self.found.write(FieldWrite { member: member.text().into(), receiver, line: self.index.line(at), class });
    }

    /// `[this.home, club.away] = …`, `({ home: this.home } = …)`.
    fn write_pattern(&mut self, pattern: Node<'t>, at: Node<'t>) {
        let (k, f) = (kinds(), fields());
        if pattern.is(k.member_expression) {
            self.write(Some(pattern), at);
        } else if !self.initializer && pattern.is_one_of(&[k.object_pattern, k.array_pattern, k.object_assignment_pattern]) {
            for part in pattern.named_children() {
                let target = if part.is_one_of(&[k.pair_pattern, k.object_assignment_pattern]) {
                    part.child(f.value).or_else(|| part.child(f.pattern)).or_else(|| part.named_children().last())
                } else {
                    Some(part)
                };
                target.into_iter().for_each(|target| self.write_pattern(target, at));
            }
        }
    }

    /// A field that is read for its value. One that is called or that a plain `=` or a pattern stores in is not; `+=` and `++` read it too.
    fn read(&mut self, node: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(member) = node.child_of(f.property, k.property_identifier) else { return };
        let patterns = [
            k.object_assignment_pattern,
            k.assignment_pattern,
            k.array_pattern,
            k.object_pattern,
            k.pair_pattern,
            k.shorthand_property_identifier_pattern,
            k.rest_pattern,
        ];
        let is_target = node.parent().is_some_and(|parent| {
            (parent.is(k.call_expression) && parent.child(f.function) == Some(node))
                || (parent.is(k.assignment_expression) && parent.child(f.left) == Some(node))
                || parent.is_one_of(&patterns)
        });
        if let Some(receiver) = self.receiver(node.child(f.object)).filter(|_| !is_target) {
            self.found.read(receiver, member.text(), self.index.line(node));
        }
    }

    /// `throw new Offside(…)`. A value that is thrown on says no type.
    fn throw(&mut self, node: Node<'t>) {
        let (k, f) = (kinds(), fields());
        let thrown = parts_of(node).next().filter(|thrown| thrown.is(k.new_expression));
        let of = thrown.and_then(|thrown| thrown.child(f.constructor)).filter(|of| of.is_one_of(&[k.identifier, k.member_expression]));
        if let Some(of) = of.map(Node::text).filter(|of| js_regex!(r"^[\w$.]+$").test(*of)) {
            self.found.throws.push(Throw { of: of.into(), line: self.index.line(node), declared: false });
        }
    }
}

fn is_class_name(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_uppercase())
}

/// The effects with the types that the comment says are thrown (`@throws {Offside}`). They are what the function promises, and so are told
/// also where its body throws them.
///
// port: src/extractors/plugins/javascript/member-effects.ts#withJsDocThrows@0cb5a8711374
pub fn with_js_doc_throws<'t>(effects: Option<Effects<'t>>, doc: Option<&str>, line: u32) -> Option<Effects<'t>> {
    let names = doc.map(js_doc_throws).unwrap_or_default();
    if names.is_empty() {
        return effects;
    }
    let mut effects = effects.unwrap_or_default();
    for of in names {
        if effects.throws.len() < MAX_FACTS && !effects.throws.iter().any(|known| known.declared && known.of == of) {
            effects.throws.push(Throw { of: of.into_owned().into(), line, declared: true });
        }
    }
    Some(effects)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    fn told(text: &str, initializer: bool) -> (Vec<String>, Vec<String>, Vec<String>) {
        with_tree(text, |index| {
            let params = [Param { name: "club".into(), of: Some("Club".into()), ..Param::default() }, Param { name: "other".into(), ..Param::default() }];
            let skip = |node: Node| node.text() == "this.skipped";
            let body = first(index, kinds().statement_block);
            let effects = member_effects_of(index, Some(body), &params, &["home".into()], initializer, Some(&skip)).unwrap_or_default();
            let writes =
                effects.field_writes.iter().map(|of| format!("{}.{}{}", of.class.as_deref().unwrap_or_default(), of.receiver, [".", &of.member].concat()));
            let reads = effects.field_reads.iter().map(|of| format!("{}.{}", of.receiver, of.member));
            (writes.collect(), reads.collect(), effects.throws.iter().map(|of| format!("{}:{}", of.of, of.line)).collect())
        })
    }

    #[test]
    fn a_field_is_told_where_it_is_known_whose_it_is() {
        let text = "function kick() {
            this.goals = club.goals; this.home.name += 1; club.points++; other.points = other.goals; Club.count = home.size;
            this.goals = 2; this.kick(); this.a.b.c = 3; this.#own = 4; this.skipped;
            [this.first, club.last] = [1]; ({ x: this.x, y: this.y = 1, ...this.rest } = club);
            (() => this.arrow)(); (function () { this.inner = this.gone })(); class Car { speed = this.no }
        }";
        let writes = [".this.goals", ".this.home.name", ".club.points", "Club..count", ".this.goals", ".this.first", ".club.last", ".this.x"];
        let reads = ["club.goals", "this.home.name", "this.home", "club.points", "home.size", "this.a.b", "this.a", "this.arrow"];
        let (written, read, _) = told(text, false);
        assert_eq!(written, writes);
        assert_eq!(read, reads);
        assert!(told(text, true).0.is_empty());
    }

    #[test]
    fn a_type_that_is_thrown_is_told_in_each_line() {
        let text = "function kick() {\n throw new Offside();\n throw /* c */ new rules.Foul(1);\n throw error;\n throw new (pick())();\n throw new Offside() }";
        assert_eq!(told(text, false).2, ["Offside:2", "rules.Foul:3", "Offside:6"]);
        let doc = "/**\n * @throws {Foul} when\n * @throws {Foul}\n * @throws {Offside}\n */";
        let throws = with_js_doc_throws(None, Some(doc), 7).unwrap().throws;
        assert_eq!(throws, ["Foul", "Offside"].map(|of| Throw { of: of.into(), line: 7, declared: true }));
        assert!(with_js_doc_throws(None, Some("/** A kick. */"), 7).is_none());
    }
}
