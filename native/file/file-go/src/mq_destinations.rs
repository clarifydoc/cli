//! The queue, the topic or the subject that a call names, read of its arguments: a text, a constant of the file, or the name
//! that a queue was declared by (`q, err := ch.QueueDeclare("matches", …)`).

use std::borrow::Cow;
use std::cell::OnceCell;

use file_program::Forms;
use js_regex::js_regex;
use lookup::LookupMap;
use model::{outside, trim};

use crate::constants::constants;
use crate::scope::{is_name, string_literal};
use crate::syntax::STRINGS;

/// The arguments of a call, whose text begins behind its bracket. Where nothing closes it the last one is not among them.
///
// port: src/extractors/plugins/go/mq-destinations.ts#callArgs@4719f3383826
pub fn arguments(text: &str) -> Vec<&str> {
    let (mut all, mut depth, mut start) = (Vec::new(), 0, 0);
    for (at, byte) in outside(text, 0, STRINGS) {
        match byte {
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' if depth == 0 => {
                let last = trim(&text[start..at]);
                if !last.is_empty() || !all.is_empty() {
                    all.push(last);
                }
                return all;
            }
            b')' | b'}' | b']' => depth -= 1,
            b',' if depth == 0 => {
                all.push(trim(&text[start..at]));
                start = at + 1;
            }
            _ => {}
        }
    }
    all
}

/// The arguments of the call whose bracket stands at a place of a line. They may go on for seven lines more.
///
// port: src/extractors/plugins/go/mq-destinations.ts#callArgs@4719f3383826
pub fn arguments_at<'t>(forms: &'t Forms<'t>, row: usize, open: usize) -> Vec<&'t str> {
    arguments(&forms.rows(forms.text, row, row + 8)[open + 1..])
}

/// What the constants of a file hold, which is read of it once.
pub struct Constants<'t> {
    pub forms: &'t Forms<'t>,
    all: OnceCell<LookupMap<&'t str, &'t str>>,
}

impl<'t> Constants<'t> {
    pub fn new(forms: &'t Forms<'t>) -> Self {
        Constants { forms, all: OnceCell::new() }
    }

    pub fn get(&self, name: &str) -> Option<&'t str> {
        self.all.get_or_init(|| constants(self.forms.raw.iter().map(|line| line.text))).get(name).copied()
    }

    /// The text that an argument of a call on a line has.
    ///
    // port: src/extractors/plugins/go/mq-destinations.ts#argValue@7c0c83d11881
    // port: src/extractors/plugins/go/mq-destinations.ts#QUEUE_NAME_RE@3a03e1b6cab2
    pub fn text_of(&self, argument: &'t str, row: usize) -> Option<Cow<'t, str>> {
        if let Some(text) = string_literal(argument) {
            return Some(text.into());
        }
        if is_name(argument) {
            return self.get(argument).map(Cow::Borrowed);
        }
        // A topic of each subscriber goes by the format of its name, or by the function that makes it, which both ends call.
        if let Some(format) = js_regex!(r#"^fmt\.Sprintf\(\s*"([^"\\]*)"\s*,[\s\S]*\)$"#).first_group(argument) {
            return Some(js_regex!(r"%[-+# 0-9.]*[sdvqx]", "g").replace(format, "{}").into());
        }
        let maker = js_regex!(r"^((?:[A-Za-z_]\w*\.)?[A-Za-z_]\w*(?:Topic|Channel|Subject|Queue|Stream))\s*\([\s\S]*\)$", "i");
        if let Some(maker) = maker.first_group(argument) {
            return Some([maker, "()"].concat().into());
        }
        let queue_of = |argument: &'t str| js_regex!(r"^([A-Za-z_]\w*)\.Name$").first_group(argument);
        let queue = queue_of(argument)?;
        let mut declares = None;
        for row in (row.saturating_sub(200)..=row).rev() {
            let line = self.forms.raw[row].text;
            if !line.contains("QueueDeclare") {
                continue;
            }
            let declares = declares.get_or_insert_with(|| {
                js_regex::dynamic(&[r"\b", queue, r"\s*(?:,\s*\w+\s*)?:?=\s*\w+\.\s*QueueDeclare\s*\("].concat(), "").expect("a name is a pattern")
            });
            let Some(found) = declares.exec(line, 0) else { continue };
            let name = arguments_at(self.forms, row, found.end() - 1).first().copied()?;
            return if queue_of(name).is_none() { self.text_of(name, row) } else { None };
        }
        None
    }
}

/// What the arguments of the calls on a line name.
pub struct Destinations<'c, 't> {
    pub constants: &'c Constants<'t>,
    pub row: usize,
    /// The last name whose text the file does not say: another one of the project may.
    pub unknown: Option<&'t str>,
}

impl<'t> Destinations<'_, 't> {
    // port: src/extractors/plugins/go/data-sources.ts#NAME_REF_RE@e4eefe445f45
    pub fn text_of(&mut self, argument: Option<&'t str>) -> Option<Cow<'t, str>> {
        let argument = argument?;
        let text = self.constants.text_of(argument, self.row);
        if text.is_none() && js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(argument) {
            self.unknown = Some(argument);
        }
        text
    }

    /// Where a message goes: `Publish(exchange, key, mandatory, immediate, message)` to its exchange, or by the one without
    /// a name to the queue of its key, any other `Publish(subject, …)` to that. The outer None: another method is no such
    /// call.
    ///
    // port: src/extractors/plugins/go/mq-destinations.ts#publishDestination@8c10fb1318d0
    pub fn of_publish(&mut self, method: &str, arguments: &[&'t str]) -> Option<Option<Cow<'t, str>>> {
        let arguments = match method {
            "Publish" => arguments,
            "PublishWithContext" => arguments.get(1..).unwrap_or_default(),
            _ => return None,
        };
        let first = self.text_of(arguments.first().copied());
        if arguments.len() >= 5 && first.as_deref() == Some("") {
            return Some(self.text_of(arguments.get(1).copied()));
        }
        Some(first)
    }

    /// Where a message comes from: `Consume(queue, …)`, `Subscribe(subject, …)`. The outer None: another method is no such
    /// call.
    ///
    // port: src/extractors/plugins/go/mq-destinations.ts#consumeDestination@cbaca5be9074
    pub fn of_consume(&mut self, method: &str, arguments: &[&'t str]) -> Option<Option<Cow<'t, str>>> {
        matches!(method, "Consume" | "Subscribe" | "QueueSubscribe" | "ChanSubscribe").then(|| self.text_of(arguments.first().copied()))
    }

    /// The queue or the topic that a call of the AWS SDK names. The struct that it is given says that, in its place or in a
    /// variable shortly before it.
    ///
    // port: src/extractors/plugins/go/mq-destinations.ts#awsMessagingCall@37ce6a2502fc
    // port: src/extractors/plugins/go/mq-destinations.ts#AWS_CALL_RE@543419ad2f5c
    // port: src/extractors/plugins/go/mq-destinations.ts#AWS_INPUT_RE@0e08d2676ee8
    // port: src/extractors/plugins/go/mq-destinations.ts#AWS_DESTINATION_RE@b4bf8b111c75
    pub fn of_aws(&mut self) -> Option<AwsCall<'t>> {
        let (forms, row) = (self.constants.forms, self.row);
        let call = js_regex!(r"\.\s*(SendMessage|SendMessageBatch|ReceiveMessage|Publish|PublishBatch)\s*\(").exec(forms.raw[row].text, 0)?;
        let arguments = arguments_at(forms, row, call.end() - 1);
        let input = arguments.get(1).or(arguments.first()).copied()?;
        let (from, input) = match js_regex!(r"&?\b(sqs|sns)\.(\w+)Input\s*\{").exec(input, 0) {
            Some(input) => (row, input),
            None => {
                let name = input.strip_prefix('&').unwrap_or(input);
                if !is_name(name) {
                    return None;
                }
                let fills = js_regex::dynamic(&[r"\b", name, r"\s*:?=\s*&?\b(?:sqs|sns)\.\w+Input\s*\{"].concat(), "").ok()?;
                let from = (row.saturating_sub(30)..row).rev().find(|row| forms.raw[*row].text.contains("Input") && fills.test(forms.raw[*row].text))?;
                (from, js_regex!(r"\b(sqs|sns)\.(\w+)Input\s*\{").exec(forms.raw[from].text, 0)?)
            }
        };
        let kind = input.get(2).filter(|kind| js_regex!(r"^(?:SendMessage|SendMessageBatch|ReceiveMessage|Publish|PublishBatch)$").test(*kind))?;
        let end = (from + 1..forms.count().min(from + 12)).find(|row| js_regex!(r"^\s*\}").test(forms.raw[*row].text));
        let filled = forms.rows(forms.text, from, end.map_or(from + 12, |end| end + 1));
        let filled = &filled[js_regex!(r"\b(?:sqs|sns)\.\w+Input\s*\{").exec(filled, 0).map_or(0, |input| input.start())..];
        let named = js_regex!(r#"\b(QueueUrl|TopicArn|TargetArn)\s*:\s*(?:aws\.String\(\s*)?("(?:[^"\\]|\\.)*"|`[^`]*`|[\w.]+)\s*\)?\s*,?"#).exec(filled, 0);
        let named = named.and_then(|named| named.get(2));
        let target = self.text_of(named);
        let unknown = named.filter(|named| target.is_none() && js_regex!(r"^[A-Za-z_][\w.]*$").test(*named));
        Some(AwsCall { is_publish: kind != "ReceiveMessage", method: call.get(1)?, target, unknown })
    }
}

/// A message that a call of the AWS SDK sends or takes.
pub struct AwsCall<'t> {
    pub is_publish: bool,
    pub method: &'t str,
    pub target: Option<Cow<'t, str>>,
    /// The name of the target, where the file does not say its text.
    pub unknown: Option<&'t str>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_call_has_arguments() {
        for (text, told) in
            [("a, f(b, c), \"),\", '(')", "a|f(b, c)|\"),\"|'('"), ("a,)", "a|"), (")", ""), ("a, b", "a"), ("[]int{1, 2}, `\\`)", "[]int{1, 2}|`\\`")]
        {
            assert_eq!(arguments(text).join("|"), told, "{text}");
        }
    }

    /// What `ask` reads of the last line.
    fn read<R>(source: &str, ask: impl FnOnce(&mut Destinations) -> R) -> R {
        with_forms(source, |forms| {
            let constants = Constants::new(forms);
            ask(&mut Destinations { constants: &constants, row: forms.count() - 1, unknown: None })
        })
    }

    #[test]
    fn an_argument_has_a_text() {
        let source = "const Season = \"season-1\"\nq, err := ch.QueueDeclare(Season, true)\np := ch.QueueDeclare(\n\tq.Name)\nr = ch.QueueDeclare(\"cup\")";
        for (argument, told) in [
            ("\"a\"", Some("a")),
            ("`b`", Some("b")),
            ("Season", Some("season-1")),
            ("season", None),
            ("fmt.Sprintf(\"club-%d.%-3s\", id, x)", Some("club-{}.{}")),
            ("league.ClubTopic(id)", Some("league.ClubTopic()")),
            ("q.Name", Some("season-1")),
            ("p.Name", None),
            ("r.Name", Some("cup")),
            ("s.Name", None),
        ] {
            assert_eq!(read(source, |line| line.text_of(Some(argument)).map(Cow::into_owned)).as_deref(), told, "{argument}");
        }
    }

    #[test]
    fn a_message_goes_somewhere() {
        let publish = |method: &str, arguments: &[&'static str]| {
            read("", |line| {
                let told = line.of_publish(method, arguments).map(|target| target.map(Cow::into_owned));
                (told, line.unknown.map(str::to_string))
            })
        };
        let told = |target: &str| (Some(Some(target.to_string())), None);
        assert_eq!(publish("Publish", &["\"goals\"", "data"]), told("goals"));
        assert_eq!(publish("Publish", &["\"league\"", "\"goal\"", "false", "false", "m"]), told("league"));
        assert_eq!(publish("PublishWithContext", &["ctx", "\"\"", "\"goals\"", "false", "false", "m"]), told("goals"));
        assert_eq!(publish("Publish", &["topics.Goals"]), (Some(None), Some("topics.Goals".to_string())));
        assert_eq!(publish("SendMessage", &["\"goals\""]), (None, None));
        let consume = |method: &str| read("", |line| line.of_consume(method, &["\"goals\"", "f"]).map(|target| target.map(Cow::into_owned)));
        assert_eq!(consume("QueueSubscribe"), Some(Some("goals".to_string())));
        assert_eq!(consume("ReadMessage"), None);
    }

    #[test]
    fn a_struct_names_a_queue() {
        let told = |source: &str| {
            read(source, |line| {
                line.of_aws()
                    .map(|call| format!("{} {} {} {}", call.is_publish, call.method, call.target.as_deref().unwrap_or("-"), call.unknown.unwrap_or("-")))
            })
        };
        for (source, expected) in [
            ("c.SendMessage(ctx, &sqs.SendMessageInput{QueueUrl: aws.String(\"goals\")})", Some("true SendMessage goals -")),
            ("in := &sqs.ReceiveMessageInput{\n\tQueueUrl: &x,\n\tTopicArn: goalsURL,\n}\nc.ReceiveMessage(ctx, in)", Some("false ReceiveMessage - goalsURL")),
            ("in := sns.PublishInput{}\nTopicArn: a\nc.Publish(ctx, &in)", Some("true Publish - a")),
            ("c.Publish(ctx, in)", None),
            ("c.Publish(ctx, &sns.CreateTopicInput{TopicArn: a})", None),
        ] {
            assert_eq!(told(source).as_deref(), expected, "{source}");
        }
    }
}
