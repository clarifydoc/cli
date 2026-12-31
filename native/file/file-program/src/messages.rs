//! The messages that a kit sends and takes in the same way in each language.

use std::borrow::Cow;

use file_core::facts::DataSource;

/// A message that Dapr's kit sends or takes: the topic is where the two ends meet.
///
// port: src/extractors/plugins/shared/dapr-pubsub.ts#daprRow@6b014dddf80e
pub fn dapr<'t>(is_publish: bool, method: &str, topic: Cow<'t, str>, line: u32) -> DataSource<'t> {
    DataSource {
        kind: if is_publish { "queue-publish" } else { "queue-consume" },
        name: ["Dapr: ", method].concat().into(),
        target: Some(topic.clone()),
        entity: Some(topic),
        line,
        ..DataSource::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::json;

    #[test]
    fn both_ends_name_the_topic() {
        assert_eq!(
            json(&dapr(true, "PublishEvent", "goals".into(), 2)),
            r#"{"kind":"queue-publish","name":"Dapr: PublishEvent","target":"goals","entity":"goals","calls":[],"line":2}"#
        );
        assert_eq!(dapr(false, "AddTopicEventHandler", "goals".into(), 2).kind, "queue-consume");
    }
}
