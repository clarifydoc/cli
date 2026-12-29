//! The advice of Spring AOP and AspectJ on the methods that it runs around. The `@Before`, `@After`, `@AfterReturning`,
//! `@AfterThrowing` and `@Around` methods of an `@Aspect` run at every method of the project that their pointcut takes, and no
//! call names them. `annotations.rs` reads the text of an annotation, `pointcut.rs` the expression in it, `patterns.rs` what
//! an expression says of a method and its type; `project.rs` knows which class a name means.

mod annotations;
mod patterns;
mod pointcut;
mod project;

use annotations::{parse_decorator, simple_name, string_arg};
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use model::{Confidence, FileId, FunctionInfo};
use pointcut::{parse_pointcut, Asked, Node};
use project::{ClassNumber, Project};

/// A class with advice or with pointcuts that others name.
struct Aspect<'m> {
    class: ClassNumber,
    advice: Vec<Advice<'m>>,
    /// By the name of their method. Nothing for a text that is no expression.
    pointcuts: NumberMap<Text, Option<Node>>,
}

struct Advice<'m> {
    /// The annotation: `Before`.
    kind: &'m str,
    method: &'m FunctionInfo,
    pointcut: Option<Node>,
}

/// The links of `aop-advice`. Overloads of a method, and advice that one method gets twice from the same line, are one link.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#AopAdviceResolver.resolve@0ea1399b5735
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    if !cx.files().any(|file| file.classes.of(run.model()).iter().any(|class| is_aspect(run, class))) {
        return Ok(Vec::new());
    }
    let project = Project::new(cx);
    let aspects = collect_aspects(run, &project)?;
    // Two classes of one name in a file are the same one here.
    let aspect_classes: NumberSet<(FileId, Text)> = aspects.iter().map(|aspect| project.named(aspect.class)).collect();
    let (mut links, mut seen) = (Vec::new(), NumberSet::default());
    for aspect in &aspects {
        for advice in &aspect.advice {
            let Some(pointcut) = &advice.pointcut else { continue };
            let (aspect_file, aspect_name) = project.named(aspect.class);
            let name = run.text(advice.method.name);
            let target = Spot { file: aspect_file, symbol: run.texts.member(aspect_name, advice.method.name), line: advice.method.line };
            let call_name = run.texts.keep(&format!("@{} {name}", advice.kind));
            for at in &project.join_points {
                let (file, class) = project.named(at.class);
                if aspect_classes.contains(&(file, class))
                    || (Asked { project: &project, aspects: &aspects, bound: advice.method, at }).node(pointcut, aspect, 0) != Some(true)
                {
                    continue;
                }
                let source = Spot { file, symbol: run.texts.member(class, at.method.name), line: at.method.line };
                if seen.insert((source.file, source.symbol, target)) {
                    links.push(DispatchLink::between(source, call_name, target, Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}

fn is_aspect(run: &Run, class: &model::ClassInfo) -> bool {
    class.decorators.of(run.model()).iter().any(|written| parse_decorator(run.text(*written)).is_some_and(|(name, _)| simple_name(name) == "Aspect"))
}

// port: src/extractors/plugins/java-kotlin/aop-advice.ts#collectAspects@3a0664cbcbd4
fn collect_aspects<'m>(run: &Run<'m>, project: &Project<'_, 'm>) -> Res<Vec<Aspect<'m>>> {
    let mut aspects = Vec::new();
    for (class, of) in project.classes() {
        if !is_aspect(run, of) {
            continue;
        }
        let mut aspect = Aspect { class, advice: Vec::new(), pointcuts: NumberMap::default() };
        for method in of.methods.of(run.model()) {
            for written in method.decorators.of(run.model()) {
                let Some((name, arguments)) = parse_decorator(run.text(*written)) else { continue };
                let kind = simple_name(name);
                let keys: &[&str] = match kind {
                    "AfterReturning" | "AfterThrowing" => &["value", "pointcut"],
                    "Pointcut" | "Before" | "After" | "Around" => &["value"],
                    _ => continue,
                };
                let Some(expression) = arguments.and_then(|arguments| string_arg(arguments, keys)) else { continue };
                let pointcut = parse_pointcut(&expression)?;
                if kind == "Pointcut" {
                    aspect.pointcuts.insert(method.name.into(), pointcut);
                } else {
                    aspect.advice.push(Advice { kind, method, pointcut });
                }
            }
        }
        if !aspect.advice.is_empty() || !aspect.pointcuts.is_empty() {
            aspects.push(aspect);
        }
    }
    Ok(aspects)
}
