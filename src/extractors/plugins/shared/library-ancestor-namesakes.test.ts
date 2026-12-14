/**
 * The JDK exception table states a class's supertypes by simple name, so a name other libraries commonly declare under
 * another superclass (a messaging connector's `ConnectException`, a web framework's `BindException`) is left out: its
 * ancestors are not the name's to say. A listed class's chain runs nearest first.
 */
import { describe, it, expect } from "vitest";
import { jvmLibraryAncestors } from "./jvm-library-ancestors.js";

describe("jvmLibraryAncestors", () => {
  it("leaves out the names libraries redeclare under another superclass", () => {
    for (const name of ["ConnectException", "BindException", "ProtocolException", "KeyException", "InvalidKeyException", "NamingException", "TimeoutException"]) {
      expect(jvmLibraryAncestors(name), name).toBeUndefined();
    }
  });

  it("lists a class's supertypes nearest first, the same list on every call", () => {
    expect(jvmLibraryAncestors("FileNotFoundException")).toEqual(["IOException", "Exception", "Throwable", "Serializable"]);
    expect(jvmLibraryAncestors("Throwable")).toEqual(["Serializable"]);
    expect(jvmLibraryAncestors("SocketTimeoutException")).toBe(jvmLibraryAncestors("SocketTimeoutException"));
    expect(jvmLibraryAncestors("toString")).toBeUndefined();
  });
});
