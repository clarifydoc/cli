//! Where in the text a byte of what the runtime read lies.

pub enum Offsets {
    /// It read the text.
    Utf8,
    /// It read UTF-16, of a text with one byte to each unit.
    Units,
    /// It read UTF-16: the offset in the text by the unit. The second unit of a character has the offset of the first.
    Utf16(Vec<u32>),
}

impl Offsets {
    pub fn utf16(text: &str, units: usize) -> Self {
        if units == text.len() {
            return Offsets::Units;
        }
        let mut at = Vec::with_capacity(units + 1);
        for (offset, sign) in text.char_indices() {
            at.extend(std::iter::repeat_n(offset as u32, sign.len_utf16()));
        }
        at.push(text.len() as u32);
        Offsets::Utf16(at)
    }

    #[inline]
    pub fn of(&self, byte: usize) -> u32 {
        match self {
            Offsets::Utf8 => byte as u32,
            Offsets::Units => (byte / 2) as u32,
            Offsets::Utf16(at) => at[byte / 2],
        }
    }
}
