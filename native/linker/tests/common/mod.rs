//! What the tests of the passes share.

/// A piece of a part that is whole numbers.
pub fn numbers(numbers: &[i32]) -> Vec<u8> {
    numbers.iter().flat_map(|number| number.to_le_bytes()).collect()
}
