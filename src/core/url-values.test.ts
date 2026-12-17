import { describe, it, expect } from "vitest";
import { isLoopbackHost, isPrivateNetworkHost, parseAddress, urlValue } from "./url-values.js";

describe("urlValue", () => {
  it("keeps addresses and strips the credentials an address carries", () => {
    expect(urlValue("http://cars:8080")).toBe("http://cars:8080");
    expect(urlValue("HTTPS://svc:s3cret@api.partner.com/v1")).toBe("https://api.partner.com/v1");
    expect(urlValue("fleet:8080")).toBe("fleet:8080");
  });

  it("drops what is not an address — connection strings, keys, templates", () => {
    expect(urlValue("Host=db;Username=app;Password=hunter2")).toBeNull();
    expect(urlValue("sk_live_abc123")).toBeNull();
    expect(urlValue("http://${HOST}:8080")).toBeNull();
    expect(urlValue("")).toBeNull();
  });
});

describe("parseAddress", () => {
  it("reads host, port (scheme default when absent) and path", () => {
    expect(parseAddress("http://Cars:8080/api/")).toEqual({ host: "cars", port: 8080, path: "/api", scheme: "http" });
    expect(parseAddress("https://api.stripe.com")).toEqual({ host: "api.stripe.com", port: 443, path: "", scheme: "https" });
    expect(parseAddress("fleet:5102")).toEqual({ host: "fleet", port: 5102, path: "" });
  });

  it("ends the host where a runtime part starts, and names none for a runtime host", () => {
    expect(parseAddress("https://api.garage.example{$endpoint}")?.host).toBe("api.garage.example");
    expect(parseAddress("https://api.garage.example${path}")?.host).toBe("api.garage.example");
    expect(parseAddress("https://${host}/cars")).toBeNull();
  });

  it("knows the machine itself", () => {
    for (const h of ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "+", "*", "10.0.2.2"]) expect(isLoopbackHost(h), h).toBe(true);
    for (const h of ["cars", "10.0.2.20", "10.1.2.2", "192.168.1.20"]) expect(isLoopbackHost(h), h).toBe(false);
  });

  it("knows an address of a private network", () => {
    for (const h of ["192.168.1.20", "10.1.2.3", "172.16.0.4", "172.31.0.4"]) expect(isPrivateNetworkHost(h), h).toBe(true);
    for (const h of ["172.32.0.4", "192.169.1.1", "8.8.8.8", "10.example.com", "cars"]) expect(isPrivateNetworkHost(h), h).toBe(false);
  });
});
