use std::cell::OnceCell;

/// A list that grows while its values are lent: none of them moves. Its owner counts them, from 1.
pub struct Rows<T> {
    /// Row n has room for 2^n values and is made whole.
    rows: [OnceCell<Box<[OnceCell<T>]>>; 32],
}

impl<T> Default for Rows<T> {
    fn default() -> Self {
        Rows { rows: [const { OnceCell::new() }; 32] }
    }
}

impl<T> Rows<T> {
    pub fn place(&self, number: u32) -> &OnceCell<T> {
        let row = number.ilog2();
        let values = self.rows[row as usize].get_or_init(|| (0..1usize << row).map(|_| OnceCell::new()).collect());
        &values[(number - (1 << row)) as usize]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_stays_where_it_is() {
        let rows = Rows::default();
        let first = rows.place(1).get_or_init(|| 7);
        for number in 2..100 {
            rows.place(number).get_or_init(|| number);
        }
        assert_eq!((*first, rows.place(1).get(), rows.place(99).get(), rows.place(100).get()), (7, Some(&7), Some(&99), None));
    }
}
