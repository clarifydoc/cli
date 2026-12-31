# Windows resources plugin

Reads the resource scripts of Windows programs (`.rc`, `.rc2`, `.dlg`, any case) with a regex front end (`RegexLangSpec`) whose hooks hand on what one token reader found. Each dialog and menu is a screen with its controls. The C and C++ code around it says who opens it and what a button does; those joins are a project pass.

## Files

- [manifest.ts](manifest.ts) — static tier. No `family`: a dialog is no C function, and a C call of the same name never reaches it.
- [tokens.ts](tokens.ts) — the words of a script, without comments, preprocessor lines and `#if 0` arms.
- [read.ts](read.ts) — dialogs, menus and controls. What is a screen, a component and an interactive element, and the sizes, are in its doc comment.
- [c-source.ts](c-source.ts) — what one C file states about resources: the calls that open one, the window classes with a menu, the ids a function tests, the calls it makes, the procedures a variable is given.
- [flow.ts](flow.ts) — what holds where a C function stands at one of its places: the ids it was asked for there, and whether the place runs at all for the constants it was handed. One pass over the statements.
- [reach.ts](reach.ts) — whether what is set at one place of a function is still there at a later one, past the arms of `if`, `switch` and `#if` and past jumps.
- [includes.ts](includes.ts) — which headers a source and a script read, through other headers and scripts.
- [classes.ts](classes.ts), [calls.ts](calls.ts) — the C++ classes of those headers with their bases, fields and bodies, and which function a call means.
- [mfc.ts](mfc.ts), [mfc-boxes.ts](mfc-boxes.ts) — the macros of MFC in one file, and the classes that show a dialog: which one, what shows it, what each control runs.
- [language.ts](language.ts) — the language a script states, and which copy of a dialog stands for the others.
- [openers.ts](openers.ts) — the project pass: code → dialog, dialog → its procedure, button → the function that tests its id, screen → the dialogs it leads to. The rules and refusals are in its doc comment.

## Rules

- **A name or a number is no proof across programs.** Every program of a tree has an `ABOUTBOX`. The nearest script by shared folders answers; two equally near decide nothing, and a script that shares fewer folders than another one does is another program's.
- **Ids every dialog has** (`IDOK`, `IDCANCEL`) are linked only where the dialog's procedure is known.
- **Several screens per file.** Core, the exports and the viewer tell them apart by name; a control belongs to each screen with a component on its line, and one on no screen's line to all of them.
- **A dialog's procedure answers for that dialog.** Where a dialog's own is unknown, a function that tests the id is no answer if it is the procedure of another dialog.
- **A procedure kept in a variable** is the one function the variable is given, in its file or else in its folder. Two functions, or a value that cannot be read, name none.
- **A dialog the program loads itself** (`FindResource` with `RT_DIALOG`) is opened where it is found, and answered by the procedure of the `…Indirect` call its handle comes to. No such call in the function: the opener is `AMBIGUOUS`, without a procedure. Another type, or one that cannot be read, is no dialog.
- **A screen leads to a dialog** where its procedure, or what runs one of its controls, comes to the opening through at most three calls. Every test on the way counts, and so does a constant handed to a function, so an opening for another screen's ids is none of this one's. A function of another program, by its folder, is followed only where a header from outside this one, which the caller includes, declares it: a library's. `AMBIGUOUS` where the procedure answers several dialogs and no id of this one alone is asked for.
- **A method is known by its class.** A call on an object whose class no header of the tree says means nothing, and neither does one a class only declares; the name alone never links. Of several with one name, the one that takes the arguments of the call; two that do name none. A procedure shared by many classes answers a dialog through the class it was opened for.
- **A header both read outranks folders.** A name that a header defines for the caller and for one script alone means that script's dialog.
- **A dialog kept once per language is one dialog.** The links go to the copy a person reads first (no language, else English); two of one name with other controls are no copies. The others are screens without a caller, and the main one names them (`otherLanguages`).
- **A menu's MFC command is `AMBIGUOUS`:** the maps say which method runs, not which class has the menu.
- **Not read:** a dialog whose name comes from a table, a string resource (`LoadString`) or a call's answer, a dialog or control given by number alone, a procedure kept in a table or a structure, ATL's message maps, MFC's map ranges, reflected messages and views made by `RUNTIME_CLASS`, a dialog a program builds in memory, and resources with no window (icons, strings, versions).
