//! The functions that run when an event comes (`.event(LeagueEvent::Kickoff, kick_off)`).

use file_program::{Forms, MessageHandler};
use js_regex::js_regex;

/// The functions that the file gives to the events of a type, over the ends of lines too.
///
// port: src/extractors/plugins/rust/event-dispatch.ts#extractEventRegistrations@d3a71630c1a3
// port: src/extractors/plugins/rust/event-dispatch.ts#EVENT_RE@a2a3e52bbc82
pub fn registrations<'t>(forms: &Forms<'t>) -> Vec<MessageHandler<'t>> {
    if !forms.text.contains(".event(") {
        return Vec::new();
    }
    let all = js_regex!(r"\.event\(\s*([A-Z]\w*Event)::([A-Z]\w*)\s*,\s*([a-z_][\w:]*)\s*,?\s*\)", "g").match_all(forms.text);
    let group = |found: &js_regex::Match<'t>, group| found.get(group).unwrap_or_default();
    all.map(|found| MessageHandler {
        message: [group(&found, 1), "::", group(&found, 2)].concat().into(),
        handler: group(&found, 3).rsplit("::").next().unwrap_or_default().into(),
        line: forms.row_of(found.start()) as u32 + 1,
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_forms};

    #[test]
    fn an_event_has_a_function() {
        with_forms("Plugin::new()\n    .event(LeagueEvent::Kickoff,\n        handlers::kick_off,\n    )\n    .event(League::Kickoff, go)\n", |forms| {
            let all: Vec<_> = registrations(forms).iter().map(record).collect();
            assert_eq!(all, [r#"{"message":"LeagueEvent::Kickoff","handler":"kick_off","line":2}"#]);
        });
    }
}
