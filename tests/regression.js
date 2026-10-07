"use strict";

// Run with Node.js from the repository root. Production code remains ES5.
const fs = require("fs");
const vm = require("vm");
const assert = require("assert");
const source = fs.readFileSync("src/pkjs/index.js", "utf8").replace(
  /\}\)\(\);\s*$/,
  "globalThis.testApi = { readVenueCache: readVenueCache, " +
    "pruneTimelinePins: pruneTimelinePins, " +
    "parseWebViewResponse: parseWebViewResponse, request: request };})();"
);
const storage = {};
const events = {};
const messages = [];
const requests = [];
const urls = [];
function Clay() {}
Clay.prototype.setSettings = function () {};
Clay.prototype.generateUrl = function () { return "clay"; };
Clay.prototype.getSettings = function (response) { return JSON.parse(response); };
function XHR() { requests.push(this); }
XHR.prototype.open = function (method, url) {
  this.method = method;
  this.url = url;
};
XHR.prototype.setRequestHeader = function () {};
XHR.prototype.send = function (body) { this.body = body; };
const ctx = {
  require: function (id) { return id === "@rebble/clay" ? Clay : []; },
  console: { log: function () {} },
  XMLHttpRequest: XHR,
  localStorage: {
    getItem: function (key) { return storage[key] || null; },
    setItem: function (key, value) { storage[key] = value; },
    removeItem: function (key) { delete storage[key]; }
  },
  Pebble: {
    addEventListener: function (name, fn) { events[name] = fn; },
    sendAppMessage: function (payload, success) {
      messages.push(payload);
      if (success) { success(); }
    },
    openURL: function (url) { urls.push(url); }
  },
  navigator: {
    geolocation: {
      getCurrentPosition: function (success) {
        success({ coords: { latitude: 1, longitude: 2 } });
      }
    }
  }
};
vm.createContext(ctx);
vm.runInContext(source, ctx);
const api = ctx.testApi;

assert.strictEqual(api.parseWebViewResponse("%E0%A4%A"), null);
assert.strictEqual(api.parseWebViewResponse("code=%25E0%25A4%25A"), null);
storage["timeline.pins"] = "{}";
assert.strictEqual(api.pruneTimelinePins(Date.now()).length, 0);
storage["timeline.pins"] = '[null,{"id":"bad","time":"wrong"}]';
assert.strictEqual(api.pruneTimelinePins(Date.now()).length, 0);
storage["foursquare.venue_cache"] = JSON.stringify({
  createdAt: Date.now(), venues: [{ id: "abc123", name: "Place" }]
});
assert.strictEqual(api.readVenueCache().length, 1);
storage["foursquare.venue_cache"] = JSON.stringify({
  createdAt: Date.now() - 300001, venues: []
});
assert.strictEqual(api.readVenueCache(), null);
storage["foursquare.access_token"] = "token";
events.appmessage({ payload: { 0: 9 } });
assert.strictEqual(requests.length, 1);
requests[0].status = 401;
requests[0].responseText = "{}";
requests[0].onload();
assert.strictEqual(storage["foursquare.access_token"], undefined);
assert.strictEqual(storage["foursquare.venue_cache"], undefined);

events.showConfiguration();
events.webviewclosed({
  response: JSON.stringify({ CLIENT_ID: "id", CLIENT_SECRET: "secret" })
});
assert.strictEqual(urls.length, 1);
events.showConfiguration();
assert.ok(urls[1].includes("oauth2/authenticate"));
events.webviewclosed({ response: "" });
events.showConfiguration();
assert.strictEqual(urls[2], "clay");
assert.ok(!Object.keys(storage).some(function (key) {
  return /client_(id|secret)/.test(key);
}));

storage["foursquare.access_token"] = "token";
events.appmessage({ payload: { 0: 6, 4: "abc123" } });
assert.ok(requests[1].body.includes("broadcast=private"));
assert.ok(requests[1].body.includes("venueId=abc123"));
let callbacks = 0;
api.request("GET", "https://example.test", null, null, function () {
  callbacks += 1;
});
const last = requests[2];
assert.strictEqual(last.timeout, 30000);
last.ontimeout();
last.onerror();
last.status = 200;
last.responseText = "{}";
last.onload();
assert.strictEqual(callbacks, 1);

const html = fs.readFileSync("src/web/callback/index.html", "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
for (const query of ["?code=a%2Bb", "?code=%E0%A4%A", "?error=access_denied"]) {
  const location = { search: query };
  vm.runInNewContext(script, { location: location });
  assert.ok(location.href.startsWith("pebblejs://close#"));
  const result = JSON.parse(decodeURIComponent(location.href.split("#")[1]));
  if (query.includes("a%2B")) {
    assert.strictEqual(result.oauth_code, "a+b");
  } else {
    assert.ok(result.error);
  }
}

ctx.Pebble.insertTimelinePin = function () {
  throw new Error("optional Timeline unavailable");
};
requests[1].status = 200;
requests[1].responseText = JSON.stringify({
  response: { checkin: { venue: { name: "Place" } } }
});
requests[1].onload();
assert.ok(messages.some(function (payload) {
  return payload[0] === 7 && payload[4] === "abc123";
}));
const originalSet = ctx.localStorage.setItem;
ctx.localStorage.setItem = function () {
  throw new Error("storage unavailable");
};
events.ready();
assert.strictEqual(messages[messages.length - 1][0], 1);
ctx.localStorage.setItem = originalSet;
console.log("Companion and OAuth callback regression checks passed");
