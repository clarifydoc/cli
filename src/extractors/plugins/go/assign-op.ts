/** The operator of a Go compound assignment (`+=`, `<<=`, `&^=`). */
export const COMPOUND_OP = String.raw`(?:<<|>>|&\^|[-+*/%&|^])=`;

/** An assignment's operator after the name it writes, plain or compound (`=`, `:=`, `+=`, `<<=`), never `==`. */
export const ASSIGN_OP = String.raw`(?:<<|>>|&\^|[-+*/%&|^])?:?=(?!=)`;
