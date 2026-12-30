//! What the name of a body holds that takes its value from another one: `kit = club`.

use std::borrow::Cow;

use js_regex::js_regex;
use lookup::LookupMap;

/// The open blocks of a body whose braces delimit them, and what binds each of its names, in the order of the text. A line is
/// told of in stretches, with each name where it is bound.
///
/// Of the TypeScript's a binding that encloses no later statement (`outside`) is not here: no ported caller has one.
#[derive(Default)]
pub struct AliasFlow<'t> {
    blocks: u32,
    /// The text behind the last statement or brace. A `{` on a later line can still belong to it.
    tail: String,
    /// The open blocks around the place. The body itself is block 0 and is not listed.
    open: Vec<Block>,
    bound: LookupMap<&'t str, Vec<Binding<'t>>>,
    aliases: LookupMap<&'t str, Alias<'t>>,
}

#[derive(Clone, Copy)]
struct Block {
    id: u32,
    /// A loop or a closure: what is bound later is seen in it the next time.
    repeats: bool,
}

struct Binding<'t> {
    /// None: it says none.
    of: Option<Cow<'t, str>>,
    block: u32,
    /// It makes a new variable of its block alone.
    is_scoped: bool,
}

struct Alias<'t> {
    head: &'t str,
    of: Option<Cow<'t, str>>,
    /// It stands in a loop or a closure, or it is not the only one of its name.
    is_unsure: bool,
}

/// What a name has of the one that it takes its value from.
#[derive(Debug, PartialEq, Eq)]
pub enum Flowed<'f> {
    /// The other name is bound once at most: its binding is the one.
    Nothing,
    /// It is bound several times, and the one that counts here says no type.
    Untyped,
    Type(&'f str),
}

impl<'t> AliasFlow<'t> {
    /// Goes on over a part of a statement: it opens and closes blocks.
    // port: src/extractors/plugins/shared/alias-flow.ts#AliasFlow.advance@7d172d98f533
    pub fn advance(&mut self, text: &str) {
        let mut behind = 0;
        for (at, byte) in text.bytes().enumerate() {
            match byte {
                b'{' => {
                    self.tail.push_str(&text[..at]);
                    self.blocks += 1;
                    self.open.push(Block { id: self.blocks, repeats: repeats(&self.tail) });
                }
                b'}' => {
                    self.open.pop();
                }
                _ => continue,
            }
            self.tail.clear();
            behind = at + 1;
        }
        self.tail.push_str(&text[behind..]);
        self.tail.push(' ');
    }

    /// A `;` ends the statement.
    // port: src/extractors/plugins/shared/alias-flow.ts#AliasFlow.terminate@a206ec230347
    pub fn end_statement(&mut self) {
        self.tail.clear();
    }

    /// The name is bound here.
    // port: src/extractors/plugins/shared/alias-flow.ts#AliasFlow.bind@256f748c21d9
    pub fn bind(&mut self, name: &'t str, of: Option<Cow<'t, str>>, is_scoped: bool) {
        let block = self.open.last().map_or(0, |block| block.id);
        self.bound.entry(name).or_default().push(Binding { of, block, is_scoped });
    }

    /// `name` takes the value of `head` here.
    // port: src/extractors/plugins/shared/alias-flow.ts#AliasFlow.alias@6d0102decad0
    pub fn alias(&mut self, name: &'t str, head: &'t str) {
        let is_open = |binding: &Binding| binding.block == 0 || self.open.iter().any(|block| block.id == binding.block);
        let last = self.bound.get(head).and_then(|all| all.iter().rfind(|binding| !binding.is_scoped || is_open(binding)));
        let of = last.filter(|binding| is_open(binding)).and_then(|binding| binding.of.clone());
        let is_unsure = self.open.iter().any(|block| block.repeats) || self.aliases.contains_key(name);
        self.aliases.insert(name, Alias { head, of, is_unsure });
    }

    /// How many times a name is bound.
    // port: src/extractors/plugins/shared/alias-flow.ts#AliasFlow.bindings@3ca77de433eb
    pub fn bindings(&self, name: &str) -> usize {
        self.bound.get(name).map_or(0, Vec::len)
    }

    // port: src/extractors/plugins/shared/alias-flow.ts#AliasFlow.typeOf@25b5c9e06dfc
    pub fn type_of(&self, name: &str) -> Flowed<'_> {
        let Some(alias) = self.aliases.get(name).filter(|alias| self.bindings(alias.head) > 1) else { return Flowed::Nothing };
        alias.of.as_deref().filter(|_| !alias.is_unsure).map_or(Flowed::Untyped, Flowed::Type)
    }
}

/// Whether what stands before a `{` makes it the body of a loop, a closure or an arm.
fn repeats(before: &str) -> bool {
    js_regex!(r"\b(?:for|while|loop|do)\b[^{};]*$|\|\s*(?:->\s*[\w:<>]+\s*)?$|\]\s*(?:\([^)]*\))?\s*(?:mutable\s*)?(?:->\s*[\w:<>]+\s*)?$|=>\s*$").test(before)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_alias_has_the_type_that_its_head_has_there() {
        let mut flow = AliasFlow::default();
        flow.bind("club", Some("Club".into()), false);
        flow.alias("first", "club");
        flow.advance("if won {");
        flow.bind("club", Some("Kit".into()), true);
        flow.alias("inner", "club");
        flow.advance("}");
        flow.alias("outer", "club");
        flow.bind("club", None, false);
        flow.alias("last", "club");
        let read = ["first", "inner", "outer", "last", "none"].map(|name| flow.type_of(name));
        assert_eq!(read, [Flowed::Type("Club"), Flowed::Type("Kit"), Flowed::Type("Club"), Flowed::Untyped, Flowed::Nothing]);
        flow.alias("first", "club");
        assert_eq!((flow.type_of("first"), flow.bindings("club")), (Flowed::Untyped, 3));
    }

    #[test]
    fn a_loop_and_a_closure_repeat() {
        for (before, is_one) in [("while won", true), ("for x in y ", true), ("|x| ", true), ("won => ", true), ("if won ", false), ("loop; ", false)] {
            assert_eq!(repeats(before), is_one, "{before}");
        }
        let mut flow = AliasFlow::default();
        flow.bind("club", Some("Club".into()), false);
        flow.bind("club", Some("Club".into()), false);
        // The brace on the next line belongs to the head of the loop.
        flow.advance("while won");
        flow.advance("{");
        flow.alias("first", "club");
        assert_eq!(flow.type_of("first"), Flowed::Untyped);
        flow.advance("}}");
        flow.advance("while won");
        flow.end_statement();
        flow.advance("{");
        flow.alias("second", "club");
        assert_eq!(flow.type_of("second"), Flowed::Type("Club"));
    }
}
