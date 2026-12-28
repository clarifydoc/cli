/** Properties by one letter, by a word, and by names that no upper case begins. */
const PROPERTIES = ["kit", "k", "Kit", "_kit", "2nd", "élan", "ßkit", "ﬁeld", "\u{10428}kit", "\u{1f697}", "homeKit", ""];

export const worlds = [{ files: [{ path: "Kits.groovy" }], ask: [["beanPropertyReads", ["groovy"], PROPERTIES]] }];
