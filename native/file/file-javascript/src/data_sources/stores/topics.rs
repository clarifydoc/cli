//! The channels that messages are sent in: the topics of MQTT and of a channel of Phoenix.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupMap;
use model::trim;

use super::MqttTopic;
use crate::data_sources::requests::{declared_param_in_scope, literal_string};
use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::Text;
use crate::shared::node_helpers::unwrap_expression;
use crate::syntax::{kinds, Steps};

fn of_text<'t>(text: impl Into<Text<'t>>) -> MqttTopic<'t> {
    MqttTopic { target: Some(text.into()), reference: None }
}

/// The topics that a client subscribes to in this file, one by one or in a list.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.subscribedTopics@438230a587bd
pub fn subscribed<'t>(index: &Index<'t>, client: &str) -> Vec<MqttTopic<'t>> {
    let client = escape(client);
    let calls =
        dynamic(&format!(r#"(?<![\w$]){client}\s*\.\s*subscribe\s*\(\s*(\[[^\]]*\]|(['"\x60])[^'"\x60]*\2|[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)"#), "g");
    let calls = calls.expect("an escaped name is a pattern");
    let mut topics: Vec<MqttTopic> = Vec::new();
    for call in calls.match_all(index.text) {
        let written = call.get(1).unwrap_or_default();
        let list = written.strip_prefix('[').unwrap_or(written);
        for topic in list.strip_suffix(']').unwrap_or(list).split(',') {
            let topic = trim(topic);
            let topic = match js_regex!(r#"^(['"\x60])([^'"\x60]*)\1$"#).exec(topic, 0) {
                Some(quoted) => Some(of_text(quoted.get(2).unwrap_or_default())),
                None => named(index, topic),
            };
            let is_new = |topic: &MqttTopic| !topics.iter().any(|known| known.target == topic.target && known.reference == topic.reference);
            topics.extend(topic.filter(is_new));
        }
    }
    topics
}

/// What an argument says of a topic. A template keeps its holes, but for those that a constant of the file fills.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.mqttTopic@63df02414283
pub fn given<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<MqttTopic<'t>> {
    let k = kinds();
    if let Some(template) = unwrap_expression(index, node).filter(|node| node.is(k.template_string)) {
        let parts = template.children().filter(|part| part.text() != "`" || part.is_named());
        let topic: String = parts
            .map(|part| {
                let held = part.is(k.template_substitution).then(|| part.named_child(0)).flatten().filter(|held| held.is(k.identifier));
                held.and_then(|name| constant(index, name.text())).unwrap_or_else(|| part.text().into())
            })
            .collect();
        return (!topic.is_empty()).then(|| of_text(topic));
    }
    if let Some(topic) = literal_string(index, node).filter(|topic| !topic.is_empty()) {
        return Some(of_text(topic));
    }
    let name = node.filter(|node| node.is_one_of(&[k.identifier, k.member_expression]))?;
    let is_parameter = declared_param_in_scope(name.text().split('.').next().unwrap_or_default(), name);
    if is_parameter {
        None
    } else {
        named(index, name.text())
    }
}

/// A constant of the file, or a name whose value another file knows. The class stays before a member of it, as two classes of a
/// file can have a field of the same name.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.namedTopic@03600dfadbf6
fn named<'t>(index: &Index<'t>, name: &'t str) -> Option<MqttTopic<'t>> {
    if let Some(topic) = constant(index, name).filter(|topic| !topic.is_empty()) {
        return Some(of_text(topic));
    }
    if !js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$").test(name) {
        return None;
    }
    let head = name.split('.').next().unwrap_or_default();
    let is_known_elsewhere =
        index.imported_databases().project_names.contains(head) || (name.contains('.') && head.starts_with(|c: char| c.is_ascii_uppercase()));
    is_known_elsewhere.then(|| MqttTopic { target: None, reference: Some(name.into()) })
}

/// The string that a name of this file stands for, or a key of an object that has one. The name is declared once, as a constant,
/// and nothing else is assigned to it.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.constantString@9becd5b4de4a
fn constant<'t>(index: &Index<'t>, name: &str) -> Option<Text<'t>> {
    let mut parts = name.split('.');
    let (head, key) = (parts.next()?, parts.next());
    if !is_name(head) || key.is_some_and(|key| !is_name(key)) {
        return None;
    }
    let head = escape(head);
    let declaration = [r"(?<![\w$.])(?:const|let|var)\s+", &head, r"\s*(?::[^=;]+)?=\s*([^;\n]*)"].concat();
    let declaration = dynamic(&declaration, "g").expect("an escaped name is a pattern");
    let mut declared = declaration.match_all(index.text);
    let (first, None) = (declared.next()?, declared.next()) else { return None };
    let assignment = dynamic(&[r"(?<![\w$.])", &head, r"\s*=[^=]"].concat(), "").expect("an escaped name is a pattern");
    if assignment.test(&*declaration.replace(index.text, "")) || !js_regex!(r"(?<![\w$.])const\s").test(first.as_str()) {
        return None;
    }
    let Some(key) = key else { return literal_text(trim(first.get(1).unwrap_or_default())) };
    let object = dynamic(&[&head, r"\s*(?::[^=;]+)?=\s*\{([^}]*)\}"].concat(), "").expect("an escaped name is a pattern");
    let members = object.first_group(index.text).filter(|members| !members.is_empty())?;
    let key = escape(key);
    let quoted = dynamic(&[r"(?:^|[,{\s])", &key, r#"\s*:\s*(['"])([^'"$]*)\1"#].concat(), "").expect("an escaped name is a pattern");
    if let Some(quoted) = quoted.exec(members, 0) {
        return Some(quoted.get(2).unwrap_or_default().into());
    }
    let template = dynamic(&[r"(?:^|[,{\s])", &key, r"\s*:\s*\x60([^\x60]*)\x60"].concat(), "").expect("an escaped name is a pattern");
    template.first_group(members).map(Text::from)
}

/// A string, or a template with its holes as they are written.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.topicLiteralText@7f74fc5862c2
fn literal_text<'t>(written: &'t str) -> Option<Text<'t>> {
    if let Some(quoted) = js_regex!(r#"^(['"])([^'"$]*)\1(?:\s+as\s+const)?[,;]?$"#).exec(written, 0) {
        return Some(quoted.get(2).unwrap_or_default().into());
    }
    js_regex!(r"^`([^`]*)`(?:\s+as\s+const)?[,;]?$").first_group(written).map(Text::from)
}

/// The names that hold a channel of Phoenix, each with its topic. One that is joined on two has none.
///
// port: src/extractors/plugins/javascript/data-sources.ts#phoenixChannelBindings@57b18b350248
pub fn phoenix_channels<'t>(text: &'t str) -> LookupMap<Text<'t>, Option<Text<'t>>> {
    let mut channels: LookupMap<Text, Option<Text>> = LookupMap::new();
    let joins = js_regex!(r"(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:this\.)?[\w$.]*\.channel\s*\(\s*([^,)\n]*)", "g");
    for join in joins.match_all(text) {
        let (name, topic) = (join.get(1).unwrap_or_default(), phoenix_topic(join.get(2).unwrap_or_default()));
        let is_other = channels.get(name).is_some_and(|known| *known != topic);
        channels.insert(name.into(), if is_other { None } else { topic });
    }
    channels
}

/// A topic of Phoenix. What is put behind a fixed beginning is `*`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#phoenixTopicPattern@486253f163e9
fn phoenix_topic(written: &str) -> Option<Text<'_>> {
    let written = trim(written);
    if let Some(whole) = js_regex!(r#"^(['"`])([^'"`$\\]*)\1$"#).exec(written, 0) {
        return Some(whole.get(2).unwrap_or_default().into());
    }
    let begun = js_regex!(r"^`([^`$\\]+)\$\{[^}]*\}`$").exec(written, 0);
    let begun = begun.or_else(|| js_regex!(r#"^(?:'([^'\\]+)'|"([^"\\]+)")\s*\+\s*[\w$.]+$"#).exec(written, 0))?;
    Some(format!("{}*", begun.first_of(1..=2)?).into())
}
