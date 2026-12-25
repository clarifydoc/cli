/**
 * Names as Python writes them: letters of any script (PEP 3131, Unicode's XID classes, the grammar's own rule too), so
 * `équipe` is a name like `team`. They are compared as written: Python also takes two spellings of one letter for the
 * same name (NFKC), which no fact of a file does.
 */
export const PY_NAME = String.raw`[\p{XID_Start}_]\p{XID_Continue}*`;
const NAME_ONLY = new RegExp(`^${PY_NAME}$`, "u");
const DOTTED_NAME_ONLY = new RegExp(String.raw`^${PY_NAME}(?:\.${PY_NAME})*$`, "u");

/** Whether `text` is one name: `clubs`. */
export const isName = (text: string): boolean => NAME_ONLY.test(text);

/** Whether `text` is a name or a path of them: `clubs`, `league.clubs`. */
export const isDottedName = (text: string): boolean => DOTTED_NAME_ONLY.test(text);

/** A module named by a text Python imports at run time (`include("league.2fa.urls")`): a part after the first may start with a digit there. */
const MODULE_TEXT = new RegExp(String.raw`^${PY_NAME}(?:\.\p{XID_Continue}+)*$`, "u");
export const isModuleText = (text: string): boolean => MODULE_TEXT.test(text);
