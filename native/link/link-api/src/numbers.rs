use lookup::LookupMap;
use model::Ordered;
use std::hash::{BuildHasherDefault, Hasher};

/// A map by numbers of the run (files, texts, records), and by pairs of them. They are dense and the run gives them out
/// itself, so nobody can choose ones that collide. Texts keep the hasher of [`LookupMap`].
pub type NumberMap<K, V> = LookupMap<K, V, BuildHasherDefault<NumberHasher>>;

/// A [`NumberMap`] that lists its rows in the order their keys came.
pub type NumberTable<K, V> = Ordered<K, V, BuildHasherDefault<NumberHasher>>;

#[derive(Default)]
pub struct NumberHasher(u64);

impl Hasher for NumberHasher {
    fn write(&mut self, bytes: &[u8]) {
        bytes.iter().for_each(|byte| self.write_u32(u32::from(*byte)));
    }

    fn write_u32(&mut self, number: u32) {
        self.0 = (self.0.rotate_left(5) ^ u64::from(number)).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn finish(&self) -> u64 {
        self.0.rotate_left(26)
    }
}
