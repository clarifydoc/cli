//! The patterns that are built while running, compiled once each.

use crate::pattern::{Error, JsRegex};
use lookup::LookupMap;
use std::cell::RefCell;
use std::rc::Rc;

/// How many patterns one generation keeps. A pattern used again moves into the new generation; one that no call asked
/// for during a whole generation is dropped, so names that are all different do not fill the memory.
const KEPT: usize = 4096;

#[derive(Default)]
struct Kept {
    new: LookupMap<String, Rc<JsRegex>>,
    old: LookupMap<String, Rc<JsRegex>>,
}

impl Kept {
    fn get(&mut self, source: &str, flags: &str) -> Result<Rc<JsRegex>, Error> {
        // Flags hold no slash, so no two patterns share a key.
        let key = [flags, "/", source].concat();
        if let Some(found) = self.new.get(&key) {
            return Ok(found.clone());
        }
        let regex = match self.old.remove(&key) {
            Some(regex) => regex,
            None => Rc::new(JsRegex::new(source, flags)?),
        };
        if self.new.len() == KEPT {
            self.old = std::mem::take(&mut self.new);
        }
        self.new.insert(key, regex.clone());
        Ok(regex)
    }
}

thread_local! {
    static PATTERNS: RefCell<Kept> = RefCell::default();
}

/// `new RegExp(source, flags)` for a pattern that is built while running, compiled when it is first asked for. An
/// error is JavaScript's SyntaxError or a form this module refuses. Text that stands for itself in `source` goes
/// through `escape`.
pub fn dynamic(source: &str, flags: &str) -> Result<Rc<JsRegex>, Error> {
    PATTERNS.with_borrow_mut(|kept| kept.get(source, flags))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pattern_is_compiled_once_and_its_flags_belong_to_it() {
        let goal = dynamic("goal", "g").unwrap();
        assert!(Rc::ptr_eq(&goal, &dynamic("goal", "g").unwrap()));
        assert!(!Rc::ptr_eq(&goal, &dynamic("goal", "gi").unwrap()));
        assert!(dynamic("goal(", "").is_err());
    }

    #[test]
    fn text_that_is_escaped_matches_itself() {
        let marks: String = (' '..='~').chain(['é', '🏆', '\n']).collect();
        for flags in ["", "u", "i"] {
            assert_eq!(dynamic(&crate::escape(&marks), flags).unwrap().exec(&*marks, 0).unwrap().as_str(), marks);
        }
        assert_eq!(crate::escape("Car.park(a|b) $1 \\d-é"), r"Car\.park\(a\|b\) \$1 \\d-é");
    }

    #[test]
    fn a_pattern_in_use_stays_and_the_rest_is_dropped() {
        let mut kept = Kept::default();
        let mut get = |source: &str| kept.get(source, "").unwrap();
        let referee = get("referee");
        for n in 0..3 * KEPT {
            get(&format!("player{n}"));
            if n % (KEPT / 2) == 0 {
                assert!(Rc::ptr_eq(&referee, &get("referee")));
            }
        }
        assert!(kept.new.len() + kept.old.len() <= 2 * KEPT);
        assert!(!kept.new.contains_key("/player0") && !kept.old.contains_key("/player0"));
    }
}
