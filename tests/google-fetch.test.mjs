import test from "node:test";
import assert from "node:assert/strict";
import { createGoogleFetch } from "../scripts/lib/google-fetch.mjs";

test("Google transport follows system HTTPS proxy without placing secrets in arguments", async () => {
  const calls = [];
  const fetch = createGoogleFetch(async (file, args, options, input) => {
    calls.push({ file, args, input });
    return file.endsWith("scutil") ? "  HTTPSEnable : 1\n  HTTPSProxy : 127.0.0.1\n  HTTPSPort : 7890\n" : '{"access_token":"short-token"}\n200';
  });
  const response = await fetch("https://oauth2.googleapis.com/token", { body: new URLSearchParams({ client_secret: "private-secret" }) });
  assert.equal((await response.json()).access_token, "short-token");
  assert.ok(calls[1].args.includes("http://127.0.0.1:7890"));
  assert.ok(calls[1].args.includes("https://www.googleapis.com/oauth2/v4/token"));
  assert.ok(!calls[1].args.join(" ").includes("private-secret"));
  assert.equal(calls[1].input, "client_secret=private-secret");
});

test("Google transport preserves OAuth errors and rejects other destinations", async () => {
  const fetch = createGoogleFetch(async file => file.endsWith("scutil") ? "HTTPSEnable : 0" : '{"error":"invalid_grant"}\n400');
  const response = await fetch("https://oauth2.googleapis.com/revoke", { body: new URLSearchParams({ token: "refresh" }) });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_grant");
  await assert.rejects(fetch("https://attacker.example", {}), /Unsupported/);
});
