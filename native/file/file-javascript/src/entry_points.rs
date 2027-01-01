//! What runs a function from outside without an address: tools of an MCP server, commands of an editor or of a shell, and jobs
//! that run by the clock. A handler that is written in place has no name: its calls belong to the function around it.

use file_tree::Node;
use js_regex::{js_regex, units};
use lookup::LookupMap;
use model::trim;

use crate::index::Index;
use crate::records::{EntryPoint, Text};
use crate::shared::node_helpers::{first_given, given, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

/// The receiver and the method of a call.
///
// port: src/extractors/plugins/javascript/entry-points.ts#calleeProperty@79dcb22f4aa9
fn callee_of<'t>(call: Node<'t>) -> Option<(&'t str, &'t str)> {
    let callee = call.child_of(fields().function, kinds().member_expression)?;
    Some((callee.text_of(fields().object)?, callee.text_of(fields().property)?))
}

/// What a string holds, or a template without holes.
///
// port: src/extractors/plugins/javascript/entry-points.ts#isString@dc4b307d1d7f
fn string_of<'t>(node: Option<&Node<'t>>) -> Option<&'t str> {
    let node = node?;
    let is_string = node.is(kinds().string) || (node.is(kinds().template_string) && !node.text().contains("${"));
    is_string.then(|| strip_quotes(node.text()))
}

/// The name of a handler: `run`, also of `this.run` and `handlers.run`.
///
// port: src/extractors/plugins/javascript/entry-points.ts#handlerName@56fc9a5b4914
fn handler_name<'t>(node: Option<Node<'t>>) -> Option<&'t str> {
    let node = node?;
    if node.is(kinds().identifier) {
        return Some(node.text());
    }
    node.text_of(fields().property).filter(|_| node.is(kinds().member_expression))
}

/// The name of a command: `deploy` of `deploy <env> [options]`.
///
// port: src/extractors/plugins/javascript/entry-points.ts#commandName@fdb6d39ff9b9
fn command_name(written: &str) -> &str {
    let written = trim(written);
    let word = js_regex!(r"\s+").exec(written, 0).map_or(written, |end| &written[..end.start()]);
    word.split(['<', '[']).next().unwrap_or_default()
}

/// The handler of the `.action(handler)` that follows a `.command("…")`.
///
// port: src/extractors/plugins/javascript/entry-points.ts#chainedAction@ca8e3678e82b
fn chained_action(command: Node<'_>) -> Option<Node<'_>> {
    /// How many calls may follow.
    const STEPS: usize = 12;
    let mut at = command;
    for _ in 0..STEPS {
        let member = at.parent().filter(|member| member.is(kinds().member_expression))?;
        let call = member.parent().filter(|call| call.is(kinds().call_expression))?;
        if member.text_of(fields().property) == Some("action") {
            return first_given(call);
        }
        at = call;
    }
    None
}

/// A schedule as it is told: what a string holds, or a short expression as it is written.
///
// port: src/extractors/plugins/javascript/entry-points.ts#scheduleText@a8d066bbd465
fn schedule_text<'t>(node: Option<Node<'t>>) -> Option<Text<'t>> {
    let node = node?;
    if node.is_one_of(&[kinds().string, kinds().template_string]) {
        return Some(strip_quotes(node.text()).into());
    }
    (units(node.text()) <= 80).then(|| node.text().into())
}

/// The schedule and the handler of `{ cronTime: "…", onTick: run }`.
///
// port: src/extractors/plugins/javascript/entry-points.ts#cronObject@37235da1235f
fn cron_object<'t>(node: Option<Node<'t>>) -> (Option<Text<'t>>, Option<Node<'t>>) {
    let (mut schedule, mut handler) = (None, None);
    let object = node.filter(|node| node.is(kinds().object));
    for pair in object.into_iter().flat_map(Node::named_children).filter(|child| child.is(kinds().pair)) {
        match strip_quotes(pair.text_of(fields().key).unwrap_or_default()) {
            "cronTime" => schedule = schedule_text(pair.child(fields().value)),
            "onTick" => handler = pair.child(fields().value),
            _ => {}
        }
    }
    (schedule, handler)
}

// port: src/extractors/plugins/javascript/entry-points.ts#extractEntryPoints@2ca0689f0cba
// port: src/extractors/plugins/javascript/entry-points.ts#SCHEDULE_HINT@6d940e7cd5c8
pub fn extract_entry_points<'t>(index: &Index<'t>) -> Vec<EntryPoint<'t>> {
    let k = kinds();
    let registers = js_regex!(r"\b(?:tool|registerTool|registerCommand|registerTextEditorCommand|command)\s*\(").test(index.text);
    let schedules = js_regex!(r"\b(?:schedule|scheduleJob|CronJob|Cron|Interval|define)\s*[(.]").test(index.text);
    let mut rows = Vec::new();
    if !registers && !schedules {
        return rows;
    }
    // `agenda.every("5 minutes", "send email")` is the schedule of a job that is defined elsewhere in the file.
    let mut intervals = LookupMap::new();
    for node in index.of_kinds(&[k.call_expression, k.new_expression, k.decorator]) {
        let line = index.line(node);
        if schedules {
            let job = if node.is(k.call_expression) {
                scheduled_call(node, line, &mut intervals)
            } else if node.is(k.new_expression) {
                cron_job(node, line)
            } else {
                scheduled_method(node, line)
            };
            rows.extend(job);
        }
        if registers && node.is(k.call_expression) {
            rows.extend(registration(node, line));
        }
    }
    for row in rows.iter_mut().filter(|row| row.framework.as_deref() == Some("agenda")) {
        if let Some(interval) = intervals.get(&*row.name) {
            row.schedule = Some(interval.clone());
        }
    }
    rows
}

fn registration<'t>(call: Node<'t>, line: u32) -> Option<EntryPoint<'t>> {
    let (receiver, method) = callee_of(call)?;
    if !matches!(method, "tool" | "registerTool" | "registerCommand" | "registerTextEditorCommand" | "command") {
        return None;
    }
    let arguments: Vec<Node> = given(call).collect();
    let name = string_of(arguments.first())?;
    let row = |kind, name: &'t str, framework: &'static str, handler: Option<Node<'t>>| {
        let handler = handler_name(handler).map(Text::Borrowed);
        Some(EntryPoint { kind, name: name.into(), line, framework: Some(framework.into()), handler, schedule: None })
    };
    let is_tool = matches!(method, "tool" | "registerTool");
    if is_tool && arguments.len() >= 2 && js_regex!(r"server|mcp", "i").test(receiver) {
        return row("mcp-tool", name, "mcp", arguments.last().copied());
    }
    if matches!(method, "registerCommand" | "registerTextEditorCommand") && receiver.ends_with("commands") {
        return row("editor-command", name, "vscode", arguments.get(1).copied());
    }
    if method == "registerTool" && js_regex!(r"\blm$").test(receiver) {
        return row("lm-tool", name, "vscode", arguments.get(1).copied());
    }
    if method != "command" || trim(name).is_empty() || name.starts_with('$') {
        return None;
    }
    // `.command(what, about, builder, handler)` of yargs, `.command(what)….action(handler)` of commander.
    match arguments.get(3).copied() {
        Some(handler) => row("cli-command", command_name(name), "yargs", Some(handler)),
        None => {
            let action = chained_action(call);
            if action.is_none() && arguments.len() < 2 {
                return None;
            }
            row("cli-command", command_name(name), "commander", action)
        }
    }
}

fn job<'t>(name: Text<'t>, line: u32, framework: &'static str, schedule: Option<Text<'t>>, handler: Option<Text<'t>>) -> Option<EntryPoint<'t>> {
    let schedule = schedule.filter(|schedule| !schedule.is_empty());
    Some(EntryPoint { kind: "scheduled-job", name, line, framework: Some(framework.into()), handler, schedule })
}

/// The job of a call. That of `agenda.every` is told to `intervals`.
///
// port: src/extractors/plugins/javascript/entry-points.ts#CRON@5187bfd1e0ad
fn scheduled_call<'t>(call: Node<'t>, line: u32, intervals: &mut LookupMap<&'t str, Text<'t>>) -> Option<EntryPoint<'t>> {
    let (receiver, method) = callee_of(call)?;
    if !matches!(method, "schedule" | "scheduleJob" | "from" | "define" | "every") {
        return None;
    }
    let arguments: Vec<Node> = given(call).collect();
    let handler = |at: usize| handler_name(arguments.get(at).copied());
    let last = || handler(arguments.len() - 1).map(Text::Borrowed);
    let written = string_of(arguments.first());
    match method {
        // `queue.schedule(…)` has no such text.
        "schedule" => {
            let cron = js_regex!(r"^(?:@(?:yearly|annually|monthly|weekly|daily|hourly|reboot)|(?:[\d*?LW#/,\-A-Za-z]+\s+){4,5}[\d*?LW#/,\-A-Za-z]+)$");
            let written = written.filter(|written| cron.test(trim(written)))?;
            job(handler(1).unwrap_or(written).into(), line, "node-cron", Some(written.into()), handler(1).map(Text::Borrowed))
        }
        // `scheduleJob([name,] rule, run)`.
        "scheduleJob" if arguments.len() >= 2 && js_regex!(r"schedule", "i").test(receiver) => {
            let named = written.filter(|_| arguments.len() >= 3);
            let rule = schedule_text(arguments.get(usize::from(named.is_some_and(|named| !named.is_empty()))).copied());
            let name = named.map(Text::Borrowed).or_else(last).or_else(|| rule.clone());
            job(name.unwrap_or("job".into()), line, "node-schedule", rule, last())
        }
        "from" if receiver == "CronJob" => {
            let (schedule, handler) = cron_object(arguments.first().copied());
            let handler = handler_name(handler).map(Text::Borrowed);
            job(handler.clone().or_else(|| schedule.clone()).unwrap_or("job".into()), line, "cron", schedule, handler)
        }
        "define" if arguments.len() >= 2 && is_agenda(receiver) => job(written?.into(), line, "agenda", None, last()),
        "every" if is_agenda(receiver) => {
            intervals.insert(string_of(arguments.get(1))?, Text::Owned(["every ", written?].concat()));
            None
        }
        _ => None,
    }
}

fn is_agenda(receiver: &str) -> bool {
    js_regex!(r"agenda", "i").test(receiver)
}

/// `new CronJob("0 * * * *", run)` or `new CronJob({ cronTime, onTick })`.
fn cron_job<'t>(node: Node<'t>, line: u32) -> Option<EntryPoint<'t>> {
    node.text_of(fields().constructor).filter(|made| *made == "CronJob")?;
    let arguments: Vec<Node> = given(node).collect();
    let (schedule, handler) = cron_object(arguments.first().copied());
    let schedule = schedule.or_else(|| schedule_text(arguments.first().copied()));
    let handler = handler_name(handler.or_else(|| arguments.get(1).copied())).map(Text::Borrowed);
    job(handler.clone().or_else(|| schedule.clone()).unwrap_or("job".into()), line, "cron", schedule, handler)
}

/// `@Cron("0 * * * *")` or `@Interval(5000)` of NestJS, on the method behind it.
fn scheduled_method<'t>(decorator: Node<'t>, line: u32) -> Option<EntryPoint<'t>> {
    let (k, f) = (kinds(), fields());
    let call = decorator.named_child(0).filter(|call| call.is(k.call_expression))?;
    let decorated_by = call.text_of(f.function).filter(|name| matches!(*name, "Cron" | "Interval"))?;
    let method = std::iter::successors(decorator.next_named_sibling(), |node| node.next_named_sibling()).find(|node| !node.is(k.decorator))?;
    let name = method.text_of(f.name).filter(|name| method.is(k.method_definition) && !name.is_empty())?;
    let class = method.parent().and_then(|body| body.parent()).filter(|class| class.is_one_of(&[k.class_declaration, k.class]));
    let class = class.and_then(|class| class.text_of(f.name)).filter(|class| !class.is_empty());
    let handler = class.map_or(Text::Borrowed(name), |class| Text::Owned([class, ".", name].concat()));
    let first = first_given(call);
    // `@Cron(when, { name: "nightly" })`.
    let named = js_regex!(r#"\bname\s*:\s*["'`]([^"'`]+)"#).first_group(call.text()).map(Text::Borrowed);
    let schedule = match decorated_by {
        "Interval" => first.map(|every| Text::Owned(["every ", every.text(), " ms"].concat())),
        _ => schedule_text(first),
    };
    job(named.unwrap_or_else(|| handler.clone()), line, "nestjs", schedule, Some(handler))
}

#[cfg(test)]
mod tests {
    use file_core::File;

    use super::*;
    use crate::{read, Grammar};

    /// The jobs of a text: name, schedule and handler.
    fn jobs(text: &str) -> Vec<String> {
        let (file, tree) = (File::default(), read(Grammar::TypeScript, text).unwrap());
        let index = Index::new(&file, &tree, "typescript", false);
        let of = |part: Option<&Text>| part.map_or("-", |part| &**part).to_string();
        extract_entry_points(&index).iter().map(|row| [row.name.to_string(), of(row.schedule.as_ref()), of(row.handler.as_ref())].join(" | ")).collect()
    }

    #[test]
    fn a_job_of_cron_may_be_an_object() {
        assert_eq!(jobs("CronJob.from({ 'cronTime': '0 * * * *', onTick: this.close });"), ["close | 0 * * * * | close"]);
        assert_eq!(jobs("CronJob.from({ cronTime: hour, onTick() {} });"), ["hour | hour | -"]);
        assert_eq!(jobs("CronJob.from({ ...rest });\nCronJob.from();"), ["job | - | -", "job | - | -"]);
        assert_eq!(jobs("new CronJob({ onTick: close, cronTime: `0 3 * * *` });"), ["close | 0 3 * * * | close"]);
        // An object that states no time is the schedule as it is written.
        assert_eq!(jobs("new CronJob({ a: 1 }, close);"), ["close | { a: 1 } | close"]);
        assert_eq!(jobs("new CronJob;\nnew CronJob(hour);"), ["job | - | -", "hour | hour | -"]);
    }

    #[test]
    fn a_schedule_may_stand_elsewhere_in_the_file() {
        assert_eq!(jobs("agenda.every('5 minutes', 'send kits');\nagenda.define('send kits', { a: 1 }, league.send);"), ["send kits | every 5 minutes | send"]);
        assert_eq!(jobs("queue.schedule('goals', close);\ncron.schedule(' */5 * * * * ', () => {});"), [" */5 * * * *  |  */5 * * * *  | -"]);
    }

    #[test]
    fn a_method_is_a_job_by_its_decorator() {
        let text = "class Club {\n  @Cron('0 0 * * *', { name: 'nightly' }) @Log() async close() {}\n  @Interval(5000) tick() {}\n  @Cron(hour) kit = 1;\n}";
        assert_eq!(jobs(text), ["nightly | 0 0 * * * | Club.close", "Club.tick | every 5000 ms | Club.tick"]);
    }
}
