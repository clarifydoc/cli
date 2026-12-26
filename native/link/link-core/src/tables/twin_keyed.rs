use crate::shape::names_twin;
use link_api::{NumberMap, Text, Texts};
use model::FileId;

/// `TwinKeyedMap` for all files in one: a value by file and key, in the order the keys came.
pub struct TwinKeyed<V> {
    pub(crate) rows: Vec<(FileId, Text, V)>,
    pub(crate) at: NumberMap<(FileId, Text), u32>,
    /// By the key of one of two classes of a name (`Table@L12`).
    pub(crate) twin: NumberMap<(FileId, Text), V>,
    /// By the path of a nested class (`Garage.Car.Builder.build`). Only asked, never gone through.
    pub(crate) qualified: NumberMap<(FileId, Text), V>,
    /// The keys of `qualified` that hold `@L`, as that of a C# class `@Lock` does. The TypeScript takes such a key for the one
    /// of a twin and does not find it here.
    unasked: NumberMap<(FileId, Text), ()>,
}

impl<V> Default for TwinKeyed<V> {
    fn default() -> Self {
        TwinKeyed { rows: Vec::new(), at: NumberMap::default(), twin: NumberMap::default(), qualified: NumberMap::default(), unasked: NumberMap::default() }
    }
}

impl<V> TwinKeyed<V> {
    /// The value of the key itself, else the one of a twin, else the one of a path.
    // port: src/core/symbol-linker.ts#TwinKeyedMap.get@79851e0adeb9
    pub fn get(&self, file: FileId, key: Text) -> Option<&V> {
        let key = (file, key);
        let own = self.at.get(&key).map(|row| &self.rows[*row as usize].2);
        own.or_else(|| self.twin.get(&key)).or_else(|| self.qualified.get(&key).filter(|_| !self.unasked.contains_key(&key)))
    }

    /// `qualified.set`.
    pub(crate) fn set_path(&mut self, texts: &Texts, file: FileId, path: Text, value: V) {
        if names_twin(texts.get(path)) {
            self.unasked.insert((file, path), ());
        }
        self.qualified.insert((file, path), value);
    }

    // port: src/core/symbol-linker.ts#TwinKeyedMap.has@d69a25c6371c
    pub fn has(&self, file: FileId, key: Text) -> bool {
        self.get(file, key).is_some()
    }

    /// `Map.set`: a key keeps the place where it came first.
    pub fn set(&mut self, file: FileId, key: Text, value: V) {
        match self.at.get(&(file, key)) {
            Some(row) => self.rows[*row as usize].2 = value,
            None => {
                self.at.insert((file, key), u32::try_from(self.rows.len()).expect("fewer rows than 2^32"));
                self.rows.push((file, key, value));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::symbol_index::testing::{with_run, NO_FACTS};

    #[test]
    fn a_key_is_asked_before_a_twin_and_a_twin_before_a_path() {
        with_run(r#"[{"filePath":"club.ts","language":"go"},{"filePath":"cup.ts","language":"go"}]"#, NO_FACTS, |run| {
            let (club, cup) = (run.files()[0].file_path, run.files()[1].file_path);
            let [kit, badge, crest] = ["Kit", "Badge", "Crest"].map(|name| run.texts.keep(name));
            let mut map = TwinKeyed::default();
            map.set(club, kit, 1);
            map.set(club, badge, 2);
            map.set(club, kit, 3);
            map.twin.insert((club, kit), 4);
            map.twin.insert((club, crest), 5);
            map.set_path(&run.texts, club, crest, 6);
            map.set_path(&run.texts, cup, crest, 7);
            assert_eq!([kit, badge, crest].map(|name| map.get(club, name).copied()), [Some(3), Some(2), Some(5)]);
            assert_eq!([kit, badge, crest].map(|name| map.has(cup, name)), [false, false, true]);
            // Every key of a twin holds `@L`, and one that does is looked for nowhere else.
            let lock = run.texts.keep("Garage.@Lock.turn");
            map.set_path(&run.texts, club, lock, 8);
            assert_eq!((map.get(club, lock), map.has(club, lock)), (None, false));
            map.twin.insert((club, lock), 9);
            assert_eq!(map.get(club, lock), Some(&9));
            assert_eq!(map.rows, [(club, kit, 3), (club, badge, 2)], "a key keeps its place");
        });
    }
}
