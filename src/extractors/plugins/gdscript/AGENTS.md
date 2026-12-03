# GDScript plugin

Reads Godot `.gd` scripts with a regex front end (`RegexLangSpec`, `index.ts`, `family: gdscript`); indentation (tabs or spaces) delimits blocks. `project.godot` is the project marker (`kind: godot`).

## Structure

- `class_name Club` makes the script a class named `Club` running to the end of the file (`blockEnds`); its base is the file's `extends` line (a name or a `res://` path). A script with no `class_name` keeps its functions free (the engine names such a script by its path). `class Rookie extends Player:` is an inner class of its own; its functions are its members.
- `func name(a: T = d, b := 1) -> R:` and `static func` are functions; a name starting with `_` is not exported; a one-line body (`func f(): return 1`) is read (`inlineBody`).
- `signal goal_scored(club)` at the class body's indentation is `ClassInfo.events`.

## Imports

- `preload("res://x/club.gd")`, `load(…)` and `extends "res://x/club.gd"`; `const Club = preload(…)` binds `Club` (namespace). Only `.gd` paths are imports: a scene or resource (`.tscn`, `.tres`) is not a module. `resolve.ts` resolves `res://` by trying the importing file's folder and each folder above it (the folder of `project.godot` is no analyzed file), innermost first.

## Calls and HTTP

- `name(`, `a.b(`, `self.f(`, `super.f(`; keywords, global engine functions and type constructors (`print`, `Vector2`) are not calls, nor is a `$Node` path or a member of a value an earlier call produced.
- `x.connect("sig", self, "_on_y")` (Godot 3) and `x.connect(_on_y)` (4): the handler is a call of the connecting function marked `passed: "argument"`, so a handler is not dead code. `emit_signal(…)` / `sig.emit()` are not linked to handlers (left).
- `request("https://host/path", headers, HTTPClient.METHOD_POST)` with a literal URL is an api-call (verb from `METHOD_*`, GET by default); a URL held in a variable is left.
