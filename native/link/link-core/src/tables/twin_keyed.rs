use crate::shape::names_twin;
use link_api::{NumberSet, NumberTable, Text, TextBits, Texts};
use model::FileId;

/// `TwinKeyedMap` for all files in one: a value by file and key, in the order the keys came.
pub struct TwinKeyed<V> {
    pub(crate) own: NumberTable<(FileId, Text), V>,
    /// By the key of one of two classes of a name (`Table@L12`).
    twin: NumberTable<(FileId, Text), V>,
    /// By the path of a nested class (`Garage.Car.Builder.build`).
    qualified: NumberTable<(FileId, Text), V>,
    /// The keys of `qualified` that hold `@L`, as that of a C# class `@Lock` does. The TypeScript takes such a key for the one
    /// of a twin and does not find it here.
    unasked: NumberSet<(FileId, Text)>,
    /// The keys of `twin` and `qualified`, whatever the file: most names that are asked for are in none of the three tables.
    beside_own: TextBits,
}

impl<V> Default for TwinKeyed<V> {
    fn default() -> Self {
        TwinKeyed {
            own: NumberTable::default(),
            twin: NumberTable::default(),
            qualified: NumberTable::default(),
            unasked: NumberSet::default(),
            beside_own: TextBits::default(),
        }
    }
}

impl<V> TwinKeyed<V> {
    /// The value of the key itself, else the one of a twin, else the one of a path.
    // port: src/core/symbol-linker.ts#TwinKeyedMap.get@79851e0adeb9
    pub fn get(&self, file: FileId, key: Text) -> Option<&V> {
        let place = (file, key);
        let own = self.own.get(place);
        if own.is_some() || !self.beside_own.contains(key) {
            return own;
        }
        self.twin.get(place).or_else(|| self.qualified.get(place).filter(|_| !self.unasked.contains(&place)))
    }

    pub fn twin(&self) -> &NumberTable<(FileId, Text), V> {
        &self.twin
    }

    pub fn qualified(&self) -> &NumberTable<(FileId, Text), V> {
        &self.qualified
    }

    /// `twin.set`.
    pub fn set_twin(&mut self, file: FileId, key: Text, value: V) {
        self.beside_own.insert(key);
        self.twin.set((file, key), value);
    }

    /// `qualified.set`.
    pub fn set_path(&mut self, texts: &Texts, file: FileId, path: Text, value: V) {
        if names_twin(texts.get(path)) {
            self.unasked.insert((file, path));
        }
        self.beside_own.insert(path);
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
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_key_is_asked_before_a_twin_and_a_twin_before_a_path() {
        with_facts(r#"[{"filePath":"club.ts","language":"go"},{"filePath":"cup.ts","language":"go"}]"#, NO_FACTS, |run| {
            let (club, cup) = (run.files()[0].file_path, run.files()[1].file_path);
            let [kit, badge, crest] = ["Kit", "Badge", "Crest"].map(|name| run.texts.keep(name));
            let mut map = TwinKeyed::default();
            map.own.set((club, kit), 1);
            map.own.set((club, badge), 2);
            map.own.set((club, kit), 3);
            map.set_twin(club, kit, 4);
            map.set_twin(club, crest, 5);
            map.set_path(&run.texts, club, crest, 6);
            map.set_path(&run.texts, cup, crest, 7);
            assert_eq!([kit, badge, crest].map(|name| map.get(club, name).copied()), [Some(3), Some(2), Some(5)]);
            assert_eq!([kit, badge, crest].map(|name| map.has(cup, name)), [false, false, true]);
            // Every key of a twin holds `@L`, and one that does is looked for nowhere else.
            let lock = run.texts.keep("Garage.@Lock.turn");
            map.set_path(&run.texts, club, lock, 8);
            assert_eq!((map.get(club, lock), map.has(club, lock)), (None, false));
            map.set_twin(club, lock, 9);
            assert_eq!(map.get(club, lock), Some(&9));
        });
    }
}
