//! The measures of a function in a language whose constructs are expressions and stand anywhere in a line:
//! `src/core/expression-complexity.ts`.

use model::{is_space, is_word_byte};

use super::Metrics;

/// What a word does in the body of a function (`ExpressionRole`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Branch,
    Else,
    Loop,
    /// A loop whose head begins with a pattern.
    Each,
    Choice,
    Function,
    Type,
    /// A pattern follows, up to an `=`.
    Pattern,
    /// The pattern ends.
    Value,
    /// Its block belongs to the value, and to no construct whose head it stands in.
    Block,
    /// No operand, and nothing else.
    Plain,
}

/// Where in an arm of a choice a level is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Arm {
    Outside,
    Label,
    Guard,
    Value,
}

/// A construct whose head is being read: the next `{` on its level opens its block. What its head holds is in it too.
struct Pending {
    role: Role,
    /// How many brackets were open where it began.
    level: usize,
    /// The nesting it stands at, and the closures open there.
    nesting: u32,
    closures: u32,
    /// Its head is in a pattern, where a brace opens no block (`if let Kit { size } = kit {`).
    in_pattern: bool,
}

/// An open bracket, with what holds again once it is closed.
struct Frame {
    nesting: u32,
    closures: u32,
    arm: Arm,
    /// The nesting of the `if` whose block this is; an `else` may follow.
    chain: Option<u32>,
    /// A block, not the fields of a value: an arm that is one ends with it.
    is_block: bool,
}

/// Brackets in one another that the parameters or the types of a head hold at most.
///
// port: src/core/expression-complexity.ts#DEEPEST@3035c5fc10cd
const DEEPEST: u32 = 50;

/// The body of a function while it is read.
struct Body<'c> {
    code: &'c str,
    role: fn(&str) -> Option<Role>,
    decisions: u32,
    cognitive: u32,
    deepest: u32,
    stack: Vec<Frame>,
    pending: Vec<Pending>,
    nesting: u32,
    /// Closures open on this level.
    closures: u32,
    arm: Arm,
    /// A value ends here, so that an operator can follow.
    is_operand: bool,
    /// The role of the word just read.
    last: Option<Role>,
    /// The nesting of the `if` whose block has just been closed.
    chain: Option<u32>,
    /// The nesting of the `if` that an `else` just read goes on with.
    other: Option<u32>,
    /// An arm that is a block has just been closed.
    arm_ended: bool,
}

/// The measures of the function in `code`, whose comments and literals are blanked. What is a literal decides whether `||`
/// behind it is an operator or a closure without parameters, so `literals` has the place of each.
///
// port: src/core/expression-complexity.ts#expressionComplexity@fc8c5535c98b
pub fn measured(code: &str, literals: &[usize], role: fn(&str) -> Option<Role>) -> Metrics {
    let mut body = Body {
        code,
        role,
        decisions: 0,
        cognitive: 0,
        deepest: 0,
        stack: Vec::new(),
        pending: Vec::new(),
        nesting: 0,
        closures: 0,
        arm: Arm::Outside,
        is_operand: false,
        last: None,
        chain: None,
        other: None,
        arm_ended: false,
    };
    if let Some(open) = body_of(code, role) {
        body.read(open + 1, literals);
    }
    Metrics { cognitive: body.cognitive, nesting_depth: body.deepest, decisions: Some(body.decisions) }
}

impl Body<'_> {
    fn read(&mut self, from: usize, literals: &[usize]) {
        let mut literals = literals.iter().copied().skip_while(|at| *at < from).peekable();
        let mut at = from;
        while let Some(c) = self.code[at..].chars().next() {
            while literals.next_if(|literal| *literal < at).is_some() {}
            if is_space(c) {
                if literals.next_if_eq(&at).is_some() {
                    self.literal();
                }
                at += c.len_utf8();
            } else if is_word(c) {
                at = self.word(at);
            } else {
                match self.sign(at) {
                    Some(end) => at = end,
                    None => return,
                }
            }
        }
    }

    /// The construct whose head this level is in.
    fn head(&mut self) -> Option<&mut Pending> {
        let level = self.stack.len();
        self.pending.last_mut().filter(|pending| pending.level == level)
    }

    fn open(&mut self, chain: Option<u32>, is_block: bool, nesting: u32, arm: Arm) {
        self.stack.push(Frame { nesting: self.nesting, closures: self.closures, arm: self.arm, chain, is_block });
        self.nesting = nesting;
        self.closures = 0;
        self.arm = arm;
        self.is_operand = false;
    }

    /// Begins a head. What it holds stands `deeper` than the construct itself, which stands at `nesting`.
    fn begin(&mut self, role: Role, nesting: u32, deeper: u32) {
        let level = self.stack.len();
        self.pending.push(Pending { role, level, nesting, closures: self.closures, in_pattern: role == Role::Each });
        self.nesting = nesting + deeper;
        self.closures = 0;
    }

    /// Ends the head that this level is in.
    fn end_head(&mut self) {
        if let Some(Pending { nesting, closures, .. }) = self.pending.pop() {
            (self.nesting, self.closures) = (nesting, closures);
        }
    }

    fn end_heads(&mut self) {
        while self.head().is_some() {
            self.end_head();
        }
    }

    /// Behind the block of an arm the next one begins.
    fn end_arm(&mut self) {
        if std::mem::take(&mut self.arm_ended) {
            self.arm = Arm::Label;
        }
    }

    fn literal(&mut self) {
        self.is_operand = true;
        (self.last, self.chain, self.other) = (None, None, None);
        self.end_arm();
    }

    fn enter(&mut self) {
        self.cognitive += 1 + self.nesting;
        self.deepest = self.deepest.max(self.nesting + 1);
    }

    /// Reads the word at a place, and gives the place behind it.
    fn word(&mut self, at: usize) -> usize {
        let word = word_at(self.code, at);
        let end = at + word.len();
        let role = if self.code[..at].ends_with("r#") { None } else { (self.role)(word) };
        let follows = self.chain.take();
        let goes_on = self.other.take();
        if follows.is_some() && (self.role)(word) == Some(Role::Else) {
            self.arm_ended = false;
        }
        self.end_arm();
        self.is_operand = role.is_none();
        self.last = role;
        match role {
            None | Some(Role::Block | Role::Plain) => {}
            Some(Role::Else) => {
                self.cognitive += u32::from(follows.is_some());
                self.other = follows;
            }
            Some(role @ (Role::Branch | Role::Loop | Role::Each | Role::Choice)) => self.construct(role, end, goes_on),
            // A type of a function (`fn(u8) -> bool`) has no name behind the word.
            Some(role @ (Role::Function | Role::Type)) => {
                if self.head().is_none() && (role == Role::Type || next_sign(self.code, end).is_some_and(is_word)) {
                    self.begin(role, self.nesting, 0);
                }
            }
            Some(role @ (Role::Pattern | Role::Value)) => {
                if let Some(head) = self.head() {
                    head.in_pattern = role == Role::Pattern;
                }
            }
        }
        end
    }

    /// The word of a construct, `end` behind it. `goes_on` is the nesting of the `if` before the `else` that it stands behind.
    fn construct(&mut self, role: Role, end: usize, goes_on: Option<u32>) {
        // `impl Kick for Player {`, `for<'a> Fn(&'a Club)`
        let is_of_type = |head: &Pending| head.role == Role::Type;
        if role == Role::Each && (self.head().is_some_and(|head| is_of_type(head)) || next_sign(self.code, end) == Some('<')) {
            return;
        }
        self.decisions += 1;
        if role == Role::Branch && self.arm == Arm::Label {
            self.arm = Arm::Guard;
            return;
        }
        if goes_on.is_none() {
            self.enter();
        }
        self.begin(role, goes_on.unwrap_or(self.nesting), 1);
    }

    /// Reads the sign at a place, and gives the place behind it. None: the body ends.
    fn sign(&mut self, at: usize) -> Option<usize> {
        let bytes = self.code.as_bytes();
        let (byte, next) = (bytes[at], bytes.get(at + 1).copied());
        let before = self.last.take();
        let goes_on = self.other.take();
        self.chain = None;
        if matches!(byte, b',' | b'?') || (byte == b'.' && next != Some(b'.')) {
            self.arm_ended = false;
        }
        self.end_arm();
        let was_operand = std::mem::replace(&mut self.is_operand, false);
        let mut end = at + 1;
        match byte {
            b'(' | b'[' => self.open(None, false, self.nesting, Arm::Outside),
            b'{' => self.brace(at, before, goes_on),
            b')' | b']' | b'}' => self.close(byte == b'}')?,
            b';' | b',' => {
                if byte == b';' {
                    self.end_heads();
                }
                self.nesting -= std::mem::take(&mut self.closures);
                if self.arm != Arm::Outside {
                    self.arm = Arm::Label;
                }
            }
            b'=' if next == Some(b'>') => {
                end += 1;
                self.end_heads();
                if self.arm != Arm::Outside {
                    self.arm = Arm::Value;
                }
            }
            b'=' if next == Some(b'=') => end += 1,
            b'=' if !matches!(bytes[at - 1], b'!' | b'<' | b'>' | b'.') => {
                if let Some(head) = self.head() {
                    head.in_pattern = false;
                }
            }
            b'&' | b'|' => {
                let is_twice = next == Some(byte);
                end += usize::from(is_twice);
                if was_operand {
                    if is_twice && self.arm != Arm::Label {
                        self.decisions += 1;
                        self.cognitive += 1;
                    }
                } else if byte == b'|' && self.arm != Arm::Label && !self.head().is_some_and(|head| head.in_pattern) {
                    if let Some(params) = if is_twice { Some(end) } else { closing_bar(self.code, end) } {
                        end = behind_result_type(self.code, params);
                        self.nesting += 1;
                        self.closures += 1;
                    }
                }
            }
            // The commas of `::<Club, Kit>` end nothing.
            b'<' if bytes[at - 1] == b':' => end = closing_angle(self.code, at).unwrap_or(end),
            // `size > 1024. && home`
            b'.' => self.is_operand = bytes[at - 1].is_ascii_digit(),
            b'?' => self.is_operand = true,
            _ => {}
        }
        Some(end)
    }

    /// A `{`, behind a word of the role `before`.
    ///
    // port: src/core/expression-complexity.ts#behindArrow@f3f0f2e3cd5a
    fn brace(&mut self, at: usize, before: Option<Role>, goes_on: Option<u32>) {
        if let Some(nesting) = goes_on {
            return self.open(None, true, nesting + 1, Arm::Outside);
        }
        let is_of_value = before == Some(Role::Block);
        let Some(role) = self.head().filter(|head| !head.in_pattern && !is_of_value).map(|head| head.role) else {
            let is_block = is_of_value || self.code[..at].trim_end_matches(is_space).ends_with("=>");
            return self.open(None, is_block, self.nesting, Arm::Outside);
        };
        self.end_head();
        let chain = (role == Role::Branch).then_some(self.nesting);
        let arm = if role == Role::Choice { Arm::Label } else { Arm::Outside };
        self.open(chain, true, self.nesting + u32::from(role != Role::Type), arm);
    }

    /// The bracket that closes this level. None: it is the one of the function.
    fn close(&mut self, is_brace: bool) -> Option<()> {
        let frame = self.stack.pop()?;
        let level = self.stack.len();
        while self.pending.last().is_some_and(|pending| pending.level > level) {
            self.pending.pop();
        }
        Frame { nesting: self.nesting, closures: self.closures, arm: self.arm, .. } = frame;
        self.is_operand = true;
        if is_brace {
            self.chain = frame.chain;
            self.arm_ended = self.arm == Arm::Value && frame.is_block && self.head().is_none();
        }
        Some(())
    }
}

/// Where the body of a function opens: the first brace behind its word that no bracket holds. None: it has no body.
///
// port: src/core/expression-complexity.ts#functionAt@200b51cfadad
fn body_of(code: &str, role: fn(&str) -> Option<Role>) -> Option<usize> {
    let bytes = code.as_bytes();
    let mut from = 0;
    while from < bytes.len() {
        let end = from + bytes[from..].iter().take_while(|byte| is_word_byte(**byte)).count();
        if end > from && role(&code[from..end]) == Some(Role::Function) {
            break;
        }
        from = end.max(from + 1);
    }
    // No word of a function: the text is read as a body with its head.
    let from = if from < bytes.len() { from } else { 0 };
    let mut depth = 0;
    for (at, byte) in bytes.iter().enumerate().skip(from) {
        match byte {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            b';' if depth == 0 => return None,
            b'{' if depth == 0 => return Some(at),
            _ => {}
        }
    }
    None
}

// port: src/core/expression-complexity.ts#isWord@272053eb9139
fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || (!c.is_ascii() && !is_space(c))
}

/// The word that begins at a place.
///
// port: src/core/expression-complexity.ts#wordAt@7cf124b1a34c
fn word_at(code: &str, at: usize) -> &str {
    let rest = &code[at..];
    &rest[..rest.find(|c| !is_word(c)).unwrap_or(rest.len())]
}

/// The first sign from a place on that is no white space.
///
// port: src/core/expression-complexity.ts#behindSpace@9e1094805499
fn next_sign(code: &str, at: usize) -> Option<char> {
    code[at..].chars().find(|c| !is_space(*c))
}

/// The place behind the head of a closure whose parameters end before `at`: a type of its result stands up to the brace of
/// its block.
///
// port: src/core/expression-complexity.ts#behindResultType@bfe7ae1571f6
fn behind_result_type(code: &str, at: usize) -> usize {
    if code[at..].trim_start_matches(is_space).starts_with("->") {
        code[at..].find('{').map_or(code.len(), |brace| at + brace)
    } else {
        at
    }
}

/// The place behind the `>` that closes the `<` at a place. None: none does before a brace or a `;`.
///
// port: src/core/expression-complexity.ts#closingAngle@97430c8a8933
fn closing_angle(code: &str, at: usize) -> Option<usize> {
    let bytes = code.as_bytes();
    let mut depth = 0;
    for (place, byte) in bytes.iter().enumerate().skip(at) {
        match byte {
            b'{' | b'}' | b';' => return None,
            b'<' => depth += 1,
            b'>' if bytes[place - 1] != b'-' => depth -= 1,
            _ => continue,
        }
        if depth == 0 {
            return Some(place + 1);
        }
        if depth > DEEPEST {
            return None;
        }
    }
    None
}

/// The place behind the `|` that ends the parameters of a closure. None: none does before their bracket closes.
///
// port: src/core/expression-complexity.ts#closingBar@e85363cbd96f
fn closing_bar(code: &str, from: usize) -> Option<usize> {
    let mut depth = 0;
    for (at, byte) in code.bytes().enumerate().skip(from) {
        match byte {
            b'(' | b'[' | b'{' if depth == DEEPEST => return None,
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth = depth.checked_sub(1)?,
            b';' if depth == 0 => return None,
            b'|' if depth == 0 => return Some(at + 1),
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn role(word: &str) -> Option<Role> {
        Some(match word {
            "if" => Role::Branch,
            "else" => Role::Else,
            "while" | "loop" => Role::Loop,
            "for" => Role::Each,
            "match" => Role::Choice,
            "fn" => Role::Function,
            "impl" => Role::Type,
            "let" => Role::Pattern,
            "in" => Role::Value,
            "unsafe" | "move" => Role::Block,
            "return" => Role::Plain,
            _ => return None,
        })
    }

    /// Decisions, cognitive complexity and nesting depth of a function with this body. A `'` stands for a literal.
    fn of(body: &str) -> (u32, u32, u32) {
        let text = format!("fn kick(shot: [u8; 3]) -> u8 {{ {body} }}");
        let literals: Vec<_> = text.match_indices('\'').map(|(at, _)| at).collect();
        let found = measured(&text.replace('\'', " "), &literals, role);
        (found.decisions.unwrap_or(0), found.cognitive, found.nesting_depth)
    }

    #[test]
    fn a_logical_operator_stands_behind_a_value() {
        assert_eq!(of("first.or(second).or_else(|| third); let win = || true; return || 2; play(move || 1, |a| 2)"), (0, 0, 0));
        assert_eq!(of("(a) || b[0] || ' || kick()? || 1024. > size || {d} || e"), (6, 6, 0));
        assert_eq!(of("first.or_else(|| a || b)"), (1, 1, 0));
    }

    #[test]
    fn a_construct_counts_wherever_its_value_goes() {
        assert_eq!(of("let goals = if home { 2 } else if away { 1 } else { 0 };"), (2, 3, 1));
        assert_eq!(of("shots.map(|shot| match shot { High => 1, _ => 2 });"), (1, 2, 2));
        assert_eq!(of("Kit { size: match shot { High => 1, _ => if home { 1 } else { 2 }, }, }"), (2, 4, 2));
    }

    #[test]
    fn a_head_goes_on_to_its_block() {
        assert_eq!(of("if shots.any(|shot| { shot.high || shot.low }) { while home { pass(); } }"), (3, 4, 2));
        assert_eq!(of("if home && near\n{ pass(); } else if match shot { High => a, _ => b } { pass(); }"), (4, 5, 2));
        assert_eq!(of("if let Kit { size, .. } = kit && size > 1 { if home { pass(); } }"), (3, 4, 2));
        assert_eq!(of("for Kit { size } in kits { if home { pass(); } }"), (2, 3, 2));
        assert_eq!(of("match unsafe { kick() } { 1 => if home { 1 } else { 2 }, _ => 3 }"), (2, 4, 2));
    }

    #[test]
    fn no_other_word_begins_a_construct() {
        assert_eq!(of("select(home); until = near; r#if(home); r#match = 1;"), (0, 0, 0));
        assert_eq!(of("let rank: for<'a> fn(&'a Club) -> bool = best; if home { pass(); }"), (1, 1, 1));
        assert_eq!(of("let Some(kit) = kit else { return a }; if home { pass(); }"), (1, 1, 1));
    }

    #[test]
    fn an_arm_ends_with_its_block_or_its_comma() {
        assert_eq!(of("match shot { 1 => { for goal in goals { if home { return 4; } } 3 } _ => 2, }"), (3, 6, 3));
        assert_eq!(of("match shot { 1 => { 2 } 3 => { 4 } 5 if home || near => { 5 } ' => {} &&Mid => 3 }"), (3, 2, 1));
        assert_eq!(of("match shot { 1 => { 2 }.max(3), 4 => Kit { size } , 5 => if home { 1 } else { 2 } 6 => 7 }"), (2, 4, 2));
    }

    #[test]
    fn a_closure_and_a_function_nest_what_they_hold() {
        assert_eq!(of("play(|shot| if home { 1 } else { 2 }, if near { 1 } else { 2 });"), (2, 5, 2));
        assert_eq!(of("play(|| -> Result<u32, Foul> { if home { pass(); } Ok(1) });"), (1, 2, 2));
        assert_eq!(of("play(|shot| kick::<Club, Kit>(if home { 1 } else { 2 }));"), (1, 3, 2));
        assert_eq!(of("impl Kick for Player { fn kick(&self) { if home { pass(); } } }"), (1, 2, 2));
    }

    #[test]
    fn a_text_that_is_no_function_is_read_to_its_end() {
        for text in ["", "fn kick();", "if home {", "fn kick() { } } if", "fn kick() { (|(|(| -> ::<a ::<b", "fn kick() { if || a { b } ; ) é || é"] {
            measured(text, &[], role);
        }
        let deep = format!("fn kick() {{ {}", "(|::<".repeat(20_000));
        assert_eq!(measured(&deep, &[], role).decisions, Some(0));
    }
}
