//! Two searches over bytes: the next byte of a set, and the next place where one of a few texts stands. In a
//! WebAssembly module both read 16 bytes at a time.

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

/// A few texts to find at once. Each place is first asked by up to four bytes, each of which knows the texts it can
/// belong to; what is left is compared. The texts share the 8 bits of that knowledge, one group of them to a bit.
#[derive(Clone, Debug)]
pub struct Needles {
    texts: Vec<Box<[u8]>>,
    any_case: bool,
    /// The texts of each bit by their numbers, lowest first.
    groups: [Vec<usize>; 8],
    /// How many bytes are asked: the length of the longest text, four at most.
    asked: usize,
    /// For each asked byte, the bits of the texts that have it there. A text that ends before it lets every byte pass.
    bits: Box<[[u8; 256]; 4]>,
    #[cfg(target_arch = "wasm32")]
    halves: [[[u8; 16]; 2]; 4],
}

impl Needles {
    /// `texts` hold no empty text; with `any_case` they are in small letters and stand for either case of ASCII letters.
    pub fn new(mut texts: Vec<Box<[u8]>>, any_case: bool) -> Needles {
        texts.sort_unstable();
        texts.dedup();
        // Neighbours in the alphabet begin alike, so few other texts look like one of a group.
        let count = texts.len().max(8);
        Needles::grouped(texts, any_case, |n| n * 8 / count)
    }

    /// The same for texts that stand by the alphabet, none of them twice, with the group of each given: 0 to 7. For many
    /// texts it pays to put those into one group that share letters at the same places, not only the first.
    pub fn grouped(texts: Vec<Box<[u8]>>, any_case: bool, group: impl Fn(usize) -> usize) -> Needles {
        debug_assert!(texts.is_sorted_by(|one, next| one < next));
        let mut needles = Needles {
            any_case,
            groups: Default::default(),
            asked: texts.iter().map(|t| t.len()).max().unwrap_or(0).min(4),
            bits: Box::new([[0; 256]; 4]),
            #[cfg(target_arch = "wasm32")]
            halves: [[[0; 16]; 2]; 4],
            texts: Vec::new(),
        };
        for (n, text) in texts.iter().enumerate() {
            let group = group(n);
            needles.groups[group].push(n);
            for at in 0..needles.asked {
                match text.get(at) {
                    Some(byte) => {
                        needles.let_pass(at, *byte, 1 << group);
                        if any_case {
                            needles.let_pass(at, byte.to_ascii_uppercase(), 1 << group);
                        }
                    }
                    None => (0..=255).for_each(|byte| needles.let_pass(at, byte, 1 << group)),
                }
            }
        }
        needles.texts = texts;
        needles
    }

    fn let_pass(&mut self, at: usize, byte: u8, bit: u8) {
        self.bits[at][usize::from(byte)] |= bit;
        #[cfg(target_arch = "wasm32")]
        {
            self.halves[at][0][usize::from(byte & 15)] |= bit;
            self.halves[at][1][usize::from(byte >> 4)] |= bit;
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
        (from..text.len()).find_map(|at| self.stands_at(text, at).map(|n| (at, n)))
    }

    /// The number of the text that stands at `at`, a place in `text`.
    #[inline]
    fn stands_at(&self, text: &[u8], at: usize) -> Option<usize> {
        let mut bits = self.bits[0][usize::from(text[at])];
        for by in 1..self.asked {
            if bits == 0 {
                return None;
            }
            // Behind the end only the texts that are not that long are left; `text_at` asks for the length.
            bits &= self.bits[by][usize::from(text.get(at + by).copied().unwrap_or(0))];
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
        let groups = self.groups.iter().enumerate().filter(|(k, _)| bits >> k & 1 == 1);
        groups.filter_map(|(_, group)| group.iter().copied().find(stands)).min()
    }

    #[cfg(target_arch = "wasm32")]
    #[target_feature(enable = "simd128")]
    fn next_wide(&self, text: &[u8], mut from: usize) -> Option<(usize, usize)> {
        use core::arch::wasm32::*;
        // SAFETY: each load reads 16 bytes of an array of 16 bytes.
        let table = |at: usize, half: usize| unsafe { v128_load(self.halves[at][half].as_ptr().cast()) };
        let tables = [0, 1, 2, 3].map(|at| [table(at, 0), table(at, 1)]);
        let ask =
            |bytes: v128, [low, high]: [v128; 2]| v128_and(u8x16_swizzle(low, v128_and(bytes, u8x16_splat(15))), u8x16_swizzle(high, u8x16_shr(bytes, 4)));
        while from + 19 <= text.len() {
            // SAFETY: the furthest load ends at `from + 19`, within the text.
            let load = |by: usize| unsafe { v128_load(text.as_ptr().add(from + by).cast()) };
            let mut bits = ask(load(0), tables[0]);
            if self.asked > 1 {
                bits = v128_and(bits, ask(load(1), tables[1]));
            }
            if self.asked > 2 {
                bits = v128_and(bits, ask(load(2), tables[2]));
            }
            if self.asked > 3 {
                bits = v128_and(bits, ask(load(3), tables[3]));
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

    /// The lowest number of a text that stands at the first place at or after `from` where one does.
    fn plain(texts: &[Box<[u8]>], any_case: bool, text: &[u8], from: usize) -> Option<(usize, usize)> {
        let stands = |own: &[u8], at: usize| {
            let there = text[at..].get(..own.len());
            there.is_some_and(|there| if any_case { there.eq_ignore_ascii_case(own) } else { there == own })
        };
        (from..text.len()).find_map(|at| Some((at, texts.iter().position(|own| stands(own, at))?)))
    }

    #[test]
    fn a_search_finds_what_a_plain_one_finds() {
        let mut seed = 88u32;
        let mut below = |end: usize| {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 16) as usize % end
        };
        for round in 0..3000 {
            let any_case = round % 2 == 0;
            let mut texts: Vec<Box<[u8]>> = (0..1 + below(20)).map(|_| (0..1 + below(6)).map(|_| b"gol\0"[below(4)]).collect()).collect();
            let text: Vec<u8> = (0..below(90)).map(|_| b"golGOL\0 7\xc3"[below(10)]).collect();
            texts.sort_unstable();
            texts.dedup();
            let groups: Vec<usize> = texts.iter().map(|_| below(8)).collect();
            let searches = [Needles::new(texts.clone(), any_case), Needles::grouped(texts.clone(), any_case, |n| groups[n])];
            for from in 0..=text.len() + 1 {
                let expected = plain(&texts, any_case, &text, from);
                for needles in &searches {
                    assert_eq!(needles.next(&text, from), expected, "{texts:?} in {text:?} from {from}");
                }
            }
        }
    }
}
