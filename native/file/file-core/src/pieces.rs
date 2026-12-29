//! Texts put together at random, for the tests that compare code with the pattern it stands for.

/// Hands over 200,000 texts of `len` pieces each, the same ones every time.
pub fn each_text(pieces: &[&str], len: usize, mut look: impl FnMut(&str)) {
    let mut state = 5u64;
    for _ in 0..200_000 {
        let mut text = String::new();
        for _ in 0..len {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            text.push_str(pieces[(state >> 33) as usize % pieces.len()]);
        }
        look(&text);
    }
}
