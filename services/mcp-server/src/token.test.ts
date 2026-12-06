import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerToken, tokenKey } from "./token.js";

const T = `bdmcp_${"0123456789abcdef".repeat(2)}_${"x".repeat(40)}-_A`;

test("accepts a well-formed token", () => {
  assert.equal(bearerToken(`Bearer ${T}`), T);
  assert.equal(bearerToken(`bearer   ${T}`), T);
});

test("refuses anything else", () => {
  assert.equal(bearerToken(undefined), null);
  assert.equal(bearerToken(T), null);
  assert.equal(bearerToken("Bearer sk-something"), null);
  assert.equal(bearerToken(`Bearer ${T}x`), null);
  assert.equal(bearerToken(`Bearer ${T.toUpperCase()}`), null);
});

test("tokenKey is stable and does not contain the token", () => {
  assert.equal(tokenKey(T), tokenKey(T));
  assert.ok(!T.includes(tokenKey(T)));
});
