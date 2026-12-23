/** A Go binary operator an assignment may combine with (`+`, `<<`, `&^`). */
export const BINARY_OP = String.raw`(?:<<|>>|&\^|[-+*/%&|^])`;

/** The operator of a Go compound assignment (`+=`, `<<=`, `&^=`). */
export const COMPOUND_OP = `${BINARY_OP}=`;

/** An assignment's operator after the name it writes, plain or compound (`=`, `:=`, `+=`, `<<=`), never `==`. */
export const ASSIGN_OP = `${BINARY_OP}?:?=(?!=)`;
