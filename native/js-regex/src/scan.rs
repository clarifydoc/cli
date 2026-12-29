//! Two searches over bytes: the next byte of a set, and the next place where one of a few texts stands. In a
//! WebAssembly module both read 16 bytes at a time.

use std::ops::Range;

/// Texts shorter than this are read byte by byte.
#[cfg(target_arch = "wasm32")]
const WIDE: usize = 24;

/// So many bytes are read one by one before a wide search for a set.
#[cfg(target_arch = "wasm32")]
const NEXT: usize = 6;

/// A set of bytes, by bit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ByteSet {
    bits: [u32; 8],
    /// For the wide search: the low half of a byte picks which high halves are in the set, one table for the bytes
    /// under 128 and one for the rest.
    #[cfg(target_arch = "wasm32")]
    halves: [[u8; 16]; 2],
}

impl ByteSet {
    /// The set of the bytes `holds` is true for.
    pub fn of(holds: impl Fn(u8) -> bool) -> ByteSet {
        let mut set = ByteSet::default();
        for byte in (0..=255u8).filter(|&b| holds(b)) {
            set.bits[usize::from(byte >> 5)] |= 1 << (byte & 31);
            #[cfg(target_arch = "wasm32")]
            {
                set.halves[usize::from(byte >> 7)][usize::from(byte & 15)] |= 1 << (byte >> 4 & 7);
            }
        }
        set
    }

    #[inline]
    pub fn holds(&self, byte: u8) -> bool {
        self.bits[usize::from(byte >> 5)] >> (byte & 31) & 1 == 1
    }

    /// The first place at or after `from` with a byte of the set.
    #[inline]
    pub fn find(&self, text: &[u8], from: usize) -> Option<usize> {
        #[cfg(target_arch = "wasm32")]
        if text.len() - from.min(text.len()) >= WIDE {
            // Often it is one of the next few, and the wide search costs more to begin.
            return match text[from..from + NEXT].iter().position(|&b| self.holds(b)) {
                Some(at) => Some(from + at),
                None => self.find_wide(text, from + NEXT),
            };
        }
        self.find_narrow(text, from)
    }

    #[inline]
    fn find_narrow(&self, text: &[u8], from: usize) -> Option<usize> {
        Some(from + text.get(from..)?.iter().position(|&b| self.holds(b))?)
    }

    #[cfg(target_arch = "wasm32")]
    #[target_feature(enable = "simd128")]
    fn find_wide(&self, text: &[u8], mut from: usize) -> Option<usize> {
        use core::arch::wasm32::*;
        // SAFETY: each load reads 16 bytes of an array of 16 bytes.
        let (low, high) = unsafe { (v128_load(self.halves[0].as_ptr().cast()), v128_load(self.halves[1].as_ptr().cast())) };
        let bits = u8x16(1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128);
        while from + 16 <= text.len() {
            // SAFETY: `from + 16` is within the text.
            let bytes = unsafe { v128_load(text.as_ptr().add(from).cast()) };
            let half = v128_and(bytes, u8x16_splat(15));
            let table = v128_bitselect(u8x16_swizzle(high, half), u8x16_swizzle(low, half), i8x16_shr(bytes, 7));
            let found = i8x16_ne(v128_and(table, u8x16_swizzle(bits, u8x16_shr(bytes, 4))), u8x16_splat(0));
            if v128_any_true(found) {
                return Some(from + i8x16_bitmask(found).trailing_zeros() as usize);
            }
            from += 16;
        }
        self.find_narrow(text, from)
    }
}

/// A few texts to find at once. Each place is first asked by up to three bytes, each of which knows the texts it can
/// belong to; what is left is compared.
#[derive(Clone, Debug)]
pub struct Needles {
    texts: Vec<Box<[u8]>>,
    any_case: bool,
    /// How many bytes are asked: the length of the shortest text, three at most.
    asked: usize,
    /// For each asked byte, the bits of the texts that have it there, as `bit` gives them.
    bits: Box<[[u8; 256]; 3]>,
    #[cfg(target_arch = "wasm32")]
    halves: [[[u8; 16]; 2]; 3],
}

/// The bit of text `n` of `count`.
fn bit(n: usize, count: usize) -> u8 {
    1 << (n * 8 / count.max(8))
}

/// The texts of `count` that have bit `k`, by their numbers.
fn texts_of(k: usize, count: usize) -> Range<usize> {
    let first = |k: usize| (k * count.max(8)).div_ceil(8).min(count);
    first(k)..first(k + 1)
}

impl Needles {
    /// `texts` hold no empty text; with `any_case` they are in small letters and stand for either case of ASCII letters.
    pub fn new(mut texts: Vec<Box<[u8]>>, any_case: bool) -> Needles {
        // Texts that begin alike share a bit, so that fewer other texts look like one of them.
        texts.sort_unstable();
        texts.dedup();
        let asked = texts.iter().map(|t| t.len()).min().unwrap_or(0).min(3);
        let mut bits = Box::new([[0u8; 256]; 3]);
        #[cfg(target_arch = "wasm32")]
        let mut halves = [[[0u8; 16]; 2]; 3];
        for (n, text) in texts.iter().enumerate() {
            for at in 0..asked {
                for byte in [text[at], if any_case { text[at].to_ascii_uppercase() } else { text[at] }] {
                    bits[at][usize::from(byte)] |= bit(n, texts.len());
                    #[cfg(target_arch = "wasm32")]
                    {
                        halves[at][0][usize::from(byte & 15)] |= bit(n, texts.len());
                        halves[at][1][usize::from(byte >> 4)] |= bit(n, texts.len());
                    }
                }
            }
        }
        Needles {
            texts,
            any_case,
            asked,
            bits,
            #[cfg(target_arch = "wasm32")]
            halves,
        }
    }

    /// The first place at or after `from` where one of the texts stands.
    #[inline]
    pub fn find(&self, text: &[u8], from: usize) -> Option<usize> {
        self.next(text, from).map(|(at, _)| at)
    }

    /// The first place at or after `from` where one of the texts stands, and the number of that text: they are counted
    /// from 0 by the alphabet. The shortest one is told where one begins as another does.
    #[inline]
    pub fn next(&self, text: &[u8], from: usize) -> Option<(usize, usize)> {
        #[cfg(target_arch = "wasm32")]
        if text.len() - from.min(text.len()) >= WIDE {
            return self.next_wide(text, from);
        }
        self.next_narrow(text, from)
    }

    fn next_narrow(&self, text: &[u8], from: usize) -> Option<(usize, usize)> {
        let last = (text.len() + 1).checked_sub(self.asked)?;
        (from..last).find_map(|at| self.stands_at(text, at).map(|n| (at, n)))
    }

    /// The number of the text that stands at `at`, where at least as many bytes are left as are asked.
    #[inline]
    fn stands_at(&self, text: &[u8], at: usize) -> Option<usize> {
        let mut bits = self.bits[0][usize::from(text[at])];
        for by in 1..self.asked {
            if bits == 0 {
                return None;
            }
            bits &= self.bits[by][usize::from(text[at + by])];
        }
        if bits == 0 {
            None
        } else {
            self.text_at(text, at, bits)
        }
    }

    /// The number of the text that stands at `at`, of those with a bit of `bits`: the lowest.
    fn text_at(&self, text: &[u8], at: usize, bits: u8) -> Option<usize> {
        let rest = &text[at..];
        let stands = |n: &usize| {
            let own = &self.texts[*n];
            // Byte by byte: most of them differ at once.
            own.len() <= rest.len() && own.iter().zip(rest).all(|(own, byte)| *own == if self.any_case { byte.to_ascii_lowercase() } else { *byte })
        };
        (0..8).filter(|k| bits >> k & 1 == 1).flat_map(|k| texts_of(k, self.texts.len())).find(stands)
    }

    #[cfg(target_arch = "wasm32")]
    #[target_feature(enable = "simd128")]
    fn next_wide(&self, text: &[u8], mut from: usize) -> Option<(usize, usize)> {
        use core::arch::wasm32::*;
        // SAFETY: each load reads 16 bytes of an array of 16 bytes.
        let table = |at: usize, half: usize| unsafe { v128_load(self.halves[at][half].as_ptr().cast()) };
        let tables = [[table(0, 0), table(0, 1)], [table(1, 0), table(1, 1)], [table(2, 0), table(2, 1)]];
        let ask =
            |bytes: v128, [low, high]: [v128; 2]| v128_and(u8x16_swizzle(low, v128_and(bytes, u8x16_splat(15))), u8x16_swizzle(high, u8x16_shr(bytes, 4)));
        while from + 18 <= text.len() {
            // SAFETY: the furthest load ends at `from + 18`, within the text.
            let load = |by: usize| unsafe { v128_load(text.as_ptr().add(from + by).cast()) };
            let mut bits = ask(load(0), tables[0]);
            if self.asked > 1 {
                bits = v128_and(bits, ask(load(1), tables[1]));
            }
            if self.asked > 2 {
                bits = v128_and(bits, ask(load(2), tables[2]));
            }
            if v128_any_true(bits) {
                let mut places = i8x16_bitmask(i8x16_ne(bits, u8x16_splat(0)));
                while places != 0 {
                    let at = from + places.trailing_zeros() as usize;
                    // The halves of a byte are asked one by one, so a place found here may still hold another byte.
                    if let Some(n) = self.stands_at(text, at) {
                        return Some((at, n));
                    }
                    places &= places - 1;
                }
            }
            from += 16;
        }
        self.next_narrow(text, from)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line of a match report, long enough for the wide search.
    const REPORT: &str = "The Referee booked the Keeper in the 88th minute; goal by the Striker, assist: Winger. \u{26bd} full time";

    #[test]
    fn a_set_is_found_at_every_place_of_a_long_text() {
        let digits = ByteSet::of(|b| b.is_ascii_digit());
        let far = ByteSet::of(|b| b >= 128);
        for from in 0..=REPORT.len() + 1 {
            let expected = |of: fn(u8) -> bool| REPORT.bytes().enumerate().skip(from).find(|&(_, b)| of(b)).map(|(i, _)| i);
            assert_eq!(digits.find(REPORT.as_bytes(), from), expected(|b| b.is_ascii_digit()), "from {from}");
            assert_eq!(far.find(REPORT.as_bytes(), from), expected(|b| b >= 128), "from {from}");
        }
    }

    #[test]
    fn the_text_that_is_found_is_told_by_the_alphabet() {
        let needles = Needles::new([&b"winger"[..], b"88", b"keeper", b"keep"].map(Into::into).into(), true);
        let mut found = Vec::new();
        let mut from = 0;
        while let Some((at, text)) = needles.next(REPORT.as_bytes(), from) {
            found.push((at, text));
            from = at + 1;
        }
        let at = |text| REPORT.find(text).unwrap();
        assert_eq!(found, [(at("Keeper"), 1), (at("88"), 0), (at("Winger"), 3)]);
    }

    #[test]
    fn the_first_of_several_texts_is_found() {
        let needles = |texts: &[&str], any_case| Needles::new(texts.iter().map(|t| t.as_bytes().into()).collect(), any_case);
        let find = |texts: &[&str], any_case, from| needles(texts, any_case).find(REPORT.as_bytes(), from);
        assert_eq!(find(&["Winger", "Striker"], false, 0), REPORT.find("Striker"));
        assert_eq!(find(&["Winger", "Striker"], false, 63), REPORT.find("Winger"));
        assert_eq!(find(&["winger", "striker"], false, 0), None);
        assert_eq!(find(&["winger", "striker"], true, 0), REPORT.find("Striker"));
        assert_eq!(find(&["time"], false, 0), Some(REPORT.len() - 4));
        assert_eq!(find(&[";"], false, 0), REPORT.find(';'));
        assert_eq!(find(&["88"], false, 0), REPORT.find("88"));
        assert_eq!(find(&["\u{26bd}"], false, 0), REPORT.find('\u{26bd}'));
        // More texts than there are bits.
        let many: Vec<String> = (0..20).map(|n| format!("bay{n}x")).chain(["Keeper".into()]).collect();
        assert_eq!(find(&many.iter().map(String::as_str).collect::<Vec<_>>(), false, 0), REPORT.find("Keeper"));
    }
}
