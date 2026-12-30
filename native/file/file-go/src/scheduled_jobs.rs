//! The functions that a clock runs: `c.AddFunc("0 30 * * *", closeBooks)`, `s.Every(1).Day().Do(closeBooks)`.

use std::borrow::Cow;

use file_program::Job;
use js_regex::js_regex;
use model::trim;

use crate::text::Text;

// port: src/extractors/plugins/go/scheduled-jobs.ts#extractGoScheduledJobs@c5d59e0d2b7c
pub fn jobs<'t>(text: &Text<'t>) -> Vec<Job<'t>> {
    if !js_regex!(r"\.(?:AddFunc|AddJob|Every|NewJob)\s*\(").test(text.forms.text) {
        return Vec::new();
    }
    let of_row = |row: usize| {
        let (framework, schedule, runs) = registered(text.raw(row))?;
        // The name of what it runs. A function that is written in its place has none.
        let name = js_regex!(r"^\s*&?([A-Za-z_][\w.]*)\s*(?:[,)]|$)").first_group(runs);
        let handler = name.filter(|name| *name != "func").and_then(|name| name.rsplit('.').next());
        let name = handler.map_or_else(|| schedule.clone(), Cow::Borrowed);
        Some(Job { name, line: row as u32 + 1, framework, schedule, handler: handler.filter(|name| !name.is_empty()).map(Cow::Borrowed) })
    };
    (0..text.count()).filter_map(of_row).collect()
}

/// The framework, the schedule and what stands behind it, for the first registration of a line.
fn registered(line: &str) -> Option<(&'static str, Cow<'_, str>, &str)> {
    if let Some(found) = js_regex!(r#"\.(AddFunc|AddJob)\s*\(\s*"([^"]+)"\s*,\s*(.*)$"#).exec(line, 0) {
        return Some(("robfig/cron", found.get(2)?.into(), found.get(3)?));
    }
    let unquoted = |text: &str| text.replace('"', "");
    if let Some(found) = js_regex!(r"\.Every\s*\(([^)]*)\)((?:\.\w+\([^)]*\))*?)\.Do\s*\(\s*(.*)$").exec(line, 0) {
        let count = Some(trim(found.get(1)?)).filter(|count| !count.is_empty()).unwrap_or("1");
        let steps = js_regex!(r"\.(\w+)\(([^)]*)\)", "g").replace_with(found.get(2)?, |step| {
            let (name, given) = (step.get(1).unwrap_or_default().to_lowercase(), step.get(2).unwrap_or_default());
            if given.is_empty() {
                [" ", &name].concat()
            } else {
                [" ", &name, " ", &unquoted(given)].concat()
            }
        });
        return Some(("gocron", ["every ", count, &steps].concat().into(), found.get(3)?));
    }
    let found = js_regex!(r"\.NewJob\s*\(\s*gocron\.(\w+Job)\(([^)]*)\)\s*,\s*gocron\.NewTask\s*\(\s*(.*)$").exec(line, 0)?;
    let kind = found.get(1)?;
    let kind = kind.strip_suffix("Job").unwrap_or(kind).to_lowercase();
    Some(("gocron", trim(&[&*kind, " ", trim(&unquoted(found.get(2)?))].concat()).to_owned().into(), found.get(3)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_job_has_a_schedule() {
        let source = [
            "c.AddFunc(\"@daily\", league.Close)",
            "c.AddJob(\"0 30 * * *\", func() { x() })",
            "s.Every(1).Day().At(\"10:30\").Do(closeBooks)",
            "s.Every().Hour().Do(func() {})",
            "s.NewJob(gocron.DurationJob(10*time.Second), gocron.NewTask(&report, 1))",
            "s.NewJob(gocron.WeeklyJob(\"\"), gocron.NewTask(a.))",
            "s.Every(2)",
        ];
        let expected = [
            "1 Close robfig/cron [@daily] Close",
            "2 0 30 * * * robfig/cron [0 30 * * *] -",
            "3 closeBooks gocron [every 1 day at 10:30] closeBooks",
            "4 every 1 hour gocron [every 1 hour] -",
            "5 report gocron [duration 10*time.Second] report",
            "6  gocron [weekly] -",
        ];
        with_text(&source.join("\n"), |text| {
            let told = |of: &Job| format!("{} {} {} [{}] {}", of.line, of.name, of.framework, of.schedule, of.handler.as_deref().unwrap_or("-"));
            assert_eq!(jobs(text).iter().map(told).collect::<Vec<_>>(), expected);
        });
    }
}
