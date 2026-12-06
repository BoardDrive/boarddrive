import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseAppUrl, parseAllowedOrigins, toOrigin } from "./app-origins";

test("origins are normalized and only http(s) counts", () => {
  assert.equal(toOrigin("https://Boarddrive.com:443/x?y=1"), "https://boarddrive.com");
  assert.equal(toOrigin("http://localhost:3000/"), "http://localhost:3000");
  assert.equal(toOrigin("javascript:alert(1)"), null);
  assert.equal(toOrigin("not a url"), null);
  assert.equal(toOrigin(undefined), null);
});

test("the default is always allowed, extras come from the list, junk is dropped", () => {
  const allowed = parseAllowedOrigins("https://boe.lincolnhs.example/", " https://boarddrive.com , nope,ftp://x.com ");
  assert.deepEqual([...allowed].sort(), ["https://boarddrive.com", "https://boe.lincolnhs.example"]);
  assert.deepEqual([...parseAllowedOrigins("https://boe.lincolnhs.example", undefined)], ["https://boe.lincolnhs.example"]);
});

test("a named app is used only when allowed; anything else falls back to the default", () => {
  const allowed = parseAllowedOrigins("https://boe.lincolnhs.example", "https://boarddrive.com");
  const dflt = "https://boe.lincolnhs.example";
  assert.deepEqual(chooseAppUrl("https://boarddrive.com", allowed, dflt), { appUrl: "https://boarddrive.com", rejected: null });
  assert.deepEqual(chooseAppUrl("https://BOARDDRIVE.com/", allowed, dflt), { appUrl: "https://boarddrive.com", rejected: null });
  assert.deepEqual(chooseAppUrl(undefined, allowed, dflt), { appUrl: dflt, rejected: null });
  assert.deepEqual(chooseAppUrl("https://evil.example", allowed, dflt), { appUrl: dflt, rejected: "evil.example" });
  assert.deepEqual(chooseAppUrl("https://boarddrive.com.evil.example", allowed, dflt), { appUrl: dflt, rejected: "boarddrive.com.evil.example" });
  assert.deepEqual(chooseAppUrl("garbage", allowed, dflt), { appUrl: dflt, rejected: "(invalid)" });
});
