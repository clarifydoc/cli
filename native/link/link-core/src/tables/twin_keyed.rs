use crate::shape::names_twin;
use link_api::{NumberMap, NumberTable, Text, Texts};
use model::FileId;

/// `TwinKeyedMap` for all files in one: a value by file and key, in the order the keys came.
pub struct TwinKeyed<V> {
    pub(crate) own: NumberTable<(FileId, Text), V>,
    /// By the key of one of two classes of a name (`Table@L12`).
    pub(crate) twin: NumberTable<(FileId, Text), V>,
    /// By the path of a nested class (`Garage.Car.Builder.build`).
    pub(crate) qualified: NumberTable<(FileId, Text), V>,
    /// The keys of `qualified` that hold `@L`, as that of a C# class `@Lock` does. The TypeScript takes such a key for the one
    /// of a twin and does not find it here.
    unasked: NumberMap<(FileId, Text), ()>,
}

impl<V> Default for TwinKeyed<V> {
    fn default() -> Self {
        TwinKeyed { own: NumberTable::default(), twin: NumberTable::default(), qualified: NumberTable::default(), unasked: NumberMap::default() }
    }
}

impl<V> TwinKeyed<V> {
    /// The value of the key itself, else the one of a twin, else the one of a path.
    // port: src/core/symbol-linker.ts#TwinKeyedMap.get@79851e0adeb9
    pub fn get(&self, file: FileId, key: Text) -> Option<&V> {
        let key = (file, key);
        self.own.get(key).or_else(|| self.twin.get(key)).or_else(|| self.qualified.get(key).filter(|_| !self.unasked.contains_key(&key)))
    }

    /// `qualified.set`.
    pub(crate) fn set_path(&mut self, texts: &Texts, file: FileId, path: Text, value: V) {
        if names_twin(texts.get(path)) {
            self.unasked.insert((file, path), ());
        }
        self.qualified.set((file, path), value);
    }

    // port: src/core/symbol-linker.ts#TwinKeyedMap.has@d69a25c6371c
    pub fn has(&self, file: FileId, key: Text) -> bool {
        self.get(file, key).is_some()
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
            map.own.set((club, kit), 1);
            map.own.set((club, badge), 2);
            map.own.set((club, kit), 3);
            map.twin.set((club, kit), 4);
            map.twin.set((club, crest), 5);
            map.set_path(&run.texts, club, crest, 6);
            map.set_path(&run.texts, cup, crest, 7);
            assert_eq!([kit, badge, crest].map(|name| map.get(club, name).copied()), [Some(3), Some(2), Some(5)]);
            assert_eq!([kit, badge, crest].map(|name| map.has(cup, name)), [false, false, true]);
            // Every key of a twin holds `@L`, and one that does is looked for nowhere else.
            let lock = run.texts.keep("Garage.@Lock.turn");
            map.set_path(&run.texts, club, lock, 8);
            assert_eq!((map.get(club, lock), map.has(club, lock)), (None, false));
            map.twin.set((club, lock), 9);
            assert_eq!(map.get(club, lock), Some(&9));
        });
    }
}
