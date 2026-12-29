//! Patterns made at random, the same ones in every run: what this module finds with its own searches and its own
//! matcher is what `regress` finds alone.

use js_regex::{JsRegex, Match, Text};

/// Numbers that look random (xorshift).
struct Dice(u64);

impl Dice {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        // Not `as usize` first: a WebAssembly module would get other numbers.
        ((self.0 >> 16) % n as u64) as usize
    }

    fn one<'a>(&mut self, of: &[&'a str]) -> &'a str {
        of[self.below(of.len())]
    }
}

const CHARACTERS: [&str; 21] = [
    "a",
    "b",
    "g",
    "goal",
    "car",
    " ",
    ",",
    r"\(",
    r"\w",
    r"\s",
    r"\S",
    ".",
    "[ab]",
    "[^a,]",
    "é",
    r"[^\s(]",
    r"[\s\S]",
    r"[\t-\r]",
    r"[\0-\x7fé]",
    r"[^\0-\x7fé]",
    "🏆",
];
const COUNTS: [&str; 10] = ["?", "??", "{1,2}", "{0,2}?", "{2}", "*", "+", "*?", "+?", "{2,}"];
const PLACES: [&str; 8] = ["^", "$", r"\b", r"\B", "(?=a)", "(?![gb])", "(?<=a)", "(?<![a,])"];
const TEXTS: [&str; 14] = ["a", "b", "g", "goal", "car", "Car", " ", "  ", ",", "(", "\n", "é", "ş", "🏆"];

/// A part of a pattern, `deep` groups at most in each other. `closed` groups can be asked for by number.
fn part(dice: &mut Dice, deep: usize, opened: &mut usize, closed: &mut Vec<usize>, out: &mut String) {
    let from = out.len();
    match dice.below(if deep > 0 { 12 } else { 8 }) {
        0 => out.push_str(dice.one(&PLACES)),
        1 if !closed.is_empty() => {
            let group = closed[dice.below(closed.len())];
            out.push_str(&format!("(?:\\{group})"));
        }
        1..=7 => out.push_str(dice.one(&CHARACTERS)),
        kind => {
            let group = (kind == 8).then(|| {
                *opened += 1;
                *opened
            });
            out.push_str(if group.is_some() { "(" } else { "(?:" });
            for arm in 0..1 + dice.below(3) {
                out.push_str(if arm > 0 { "|" } else { "" });
                // Two in ten arms take nothing.
                (0..(dice.below(10) + 1) / 3).for_each(|_| part(dice, deep - 1, opened, closed, out));
            }
            out.push(')');
            closed.extend(group);
        }
    }
    let ends_in_place = PLACES.iter().any(|place| out.ends_with(place));
    if !ends_in_place && dice.below(3) == 0 {
        // Any number of rounds inside any number of rounds takes for ever on a text that does not match.
        let counts = if out[from..].contains(['*', '+', '{']) { &COUNTS[..4] } else { &COUNTS };
        out.push_str(dice.one(counts));
    }
}

fn places(m: Match) -> Vec<Option<std::ops::Range<usize>>> {
    (0..=m.group_count()).map(|group| m.span(group)).collect()
}

#[test]
fn the_modules_own_searches_find_what_the_engine_finds() {
    let mut dice = Dice(0x5eed_0f93);
    let (mut patterns, mut walked, mut matches) = (0, 0, 0);
    // Without optimization a pattern takes 30 times as long to compile.
    let enough = if cfg!(debug_assertions) { 1000 } else { 6000 };
    while patterns < enough {
        let (mut source, mut opened, mut closed) = (String::new(), 0, Vec::new());
        for arm in 0..1 + dice.below(8) / 6 {
            source.push_str(if arm > 0 { "|" } else { "" });
            (0..1 + dice.below(5)).for_each(|_| part(&mut dice, 2, &mut opened, &mut closed, &mut source));
        }
        let flags = dice.one(&["", "", "g", "i", "m", "y", "u", "iu"]);
        // A repetition that is refused.
        let Ok(own) = JsRegex::new(&source, flags) else { continue };
        let engine = JsRegex::plain(&source, flags).unwrap();
        patterns += 1;
        walked += usize::from(own.is_walked());
        for _ in 0..8 {
            let text: String = (0..dice.below(14)).map(|_| dice.one(&TEXTS)).collect();
            let text = Text::new(&text);
            for from in [0, 1, dice.below(12)] {
                let (own, engine) = (own.exec(text, from).map(places), engine.exec(text, from).map(places));
                assert_eq!(own, engine, "/{source}/{flags} from {from} on {:?}", text.as_str());
                matches += usize::from(own.is_some());
            }
        }
    }
    assert!(walked > enough * 2 / 5 && matches > enough * 6, "{walked} walked, {matches} matches");
}
