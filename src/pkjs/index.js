/**
 *
 * Copyright (C) 2026 sonohen
 * Released under the MIT License
 * https://opensource.org/licenses/mit-license.php
 *
 */

"use strict";
var Clay = require("@rebble/clay");
var clayConfig = require("./config.json");

(function () {
  // Must match enum MessageKey and enum Command in ../c/swarm_checkin.c.
  var KEY = {
    COMMAND: 0,
    STATUS: 1,
    COUNT: 2,
    INDEX: 3,
    VENUE_ID: 4,
    VENUE_NAME: 5,
  };
  var COMMAND = {
    READY: 1,
    FETCH_VENUES: 2,
    VENUES_BEGIN: 3,
    VENUE: 4,
    VENUES_END: 5,
    CHECK_IN: 6,
    CHECK_IN_SUCCESS: 7,
    ERROR: 8,
    REFRESH_VENUES: 9,
  };
  var STORAGE = {
    ACCESS_TOKEN: "foursquare.access_token",
    VENUE_CACHE: "foursquare.venue_cache",
    TIMELINE_PINS: "timeline.pins",
  };
  var API_BASE = "https://api.foursquare.com/v2";
  // Foursquare v2 requires a fixed version date. Update this only after
  // reviewing the API changelog and testing against the new version.
  var API_VERSION = "20250101";
  var MAX_VENUES = 10;
  var REQUEST_TIMEOUT_MS = 30000;
  var VENUE_CACHE_DURATION_MS = 5 * 60 * 1000;
  // Foursquare returns the authorization code as a query parameter, while
  // Pebble passes the fragment after pebblejs://close to webviewclosed.
  // This static page bridges the two URL formats.
  var REDIRECT_URI = "https://sonohen.net/pebblewarm/callback/";
  var clay = new Clay(clayConfig, null, { autoHandleEvents: false });
  var pendingWebView = null;
  var oauthCredentials = null;
  var oauthReady = false;

  function get(key) {
    return localStorage.getItem(key);
  }
  function set(key, value) {
    localStorage.setItem(key, value);
  }
  function remove(key) {
    localStorage.removeItem(key);
  }

  function messagePayload(command, fields) {
    var payload = {};
    payload[KEY.COMMAND] = command;
    Object.keys(fields || {}).forEach(function (key) {
      payload[KEY[key]] = fields[key];
    });
    return payload;
  }

  function send(payload, success, failure) {
    Pebble.sendAppMessage(
      payload,
      success || function () {},
      failure || function () {}
    );
  }

  function reportError(message) {
    send(messagePayload(COMMAND.ERROR, {
      STATUS: String(message || "Request failed").slice(0, 90)
    }));
  }

  function requireCredentials() {
    var value = oauthCredentials;
    if (!value || !value.clientId || !value.clientSecret) {
      reportError("Set Foursquare credentials");
      return null;
    }
    return value;
  }

  function encodeForm(params) {
    return Object.keys(params)
      .map(function (key) {
        return encodeURIComponent(key) + "=" + encodeURIComponent(params[key]);
      })
      .join("&");
  }

  function request(method, url, headers, body, callback) {
    var xhr = new XMLHttpRequest();
    var completed = false;
    function finish(status, data) {
      if (!completed) {
        completed = true;
        callback(status, data);
      }
    }
    xhr.open(method, url, true);
    xhr.timeout = REQUEST_TIMEOUT_MS;
    Object.keys(headers || {}).forEach(function (key) {
      xhr.setRequestHeader(key, headers[key]);
    });
    xhr.onload = function () {
      var data = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : {};
      } catch (error) {
        // Invalid JSON is reported as a failed response by the caller.
      }
      finish(xhr.status, data);
    };
    xhr.onerror = function () {
      finish(0, null);
    };
    xhr.ontimeout = xhr.onerror;
    xhr.send(body || null);
  }

  function apiError(operation, status, data) {
    var detail = data && data.meta && data.meta.errorDetail;
    if (status === 0) {
      return "Network error during " + operation;
    }
    if (status === 400) {
      return detail || "Invalid " + operation + " request";
    }
    if (status === 401) {
      return "Authorization expired";
    }
    if (status === 403) {
      return detail || operation + " is not permitted";
    }
    if (status === 429) {
      return "Foursquare rate limit reached";
    }
    if (status >= 500) {
      return "Foursquare is unavailable";
    }
    return detail || operation + " failed";
  }

  function authorizationUrl() {
    var value = requireCredentials();
    if (!value) {
      return null;
    }
    return (
      "https://foursquare.com/oauth2/authenticate?" +
      encodeForm({
        client_id: value.clientId,
        response_type: "code",
        redirect_uri: REDIRECT_URI,
      })
    );
  }

  function beginAuthorization() {
    var url = authorizationUrl();
    if (!url) {
      return;
    }
    pendingWebView = "oauth";
    console.log("Opening Foursquare authorization WebView");
    Pebble.openURL(url);
  }

  function exchangeCode(code) {
    var value = requireCredentials();
    if (!value) {
      return;
    }
    var url =
      "https://foursquare.com/oauth2/access_token?" +
      encodeForm({
        client_id: value.clientId,
        client_secret: value.clientSecret,
        grant_type: "authorization_code",
        redirect_uri: REDIRECT_URI,
        code: code,
      });
    request(
      "GET",
      url,
      { Accept: "application/json" },
      null,
      function (status, data) {
        if (status === 200 && data && data.access_token) {
          set(STORAGE.ACCESS_TOKEN, data.access_token);
          remove(STORAGE.VENUE_CACHE);
          oauthCredentials = null;
          oauthReady = false;
          fetchVenues(true);
        } else {
          oauthCredentials = null;
          oauthReady = false;
          reportError(apiError("authorization", status, data));
        }
      }
    );
  }

  function getPosition(success) {
    navigator.geolocation.getCurrentPosition(
      success,
      function (error) {
        if (error && error.code === 1) {
          reportError("Location permission denied");
        } else if (error && error.code === 3) {
          reportError("Location request timed out");
        } else {
          reportError("Location is unavailable");
        }
      },
      { enableHighAccuracy: true, maximumAge: 5 * 60 * 1000, timeout: 10000 }
    );
  }

  function sendVenues(venues, complete) {
    var index = 0;
    send(
      messagePayload(COMMAND.VENUES_BEGIN, { COUNT: venues.length }),
      function () {
        function sendNext() {
          if (index === venues.length) {
            send(
              messagePayload(COMMAND.VENUES_END),
              complete || function () {},
              function () {
                reportError("Could not send place list");
              }
            );
            return;
          }
          var venue = venues[index];
          send(
            messagePayload(COMMAND.VENUE, {
              INDEX: index,
              VENUE_ID: venue.id,
              VENUE_NAME: venue.name
            }),
            function () {
              index += 1;
              sendNext();
            },
            function () {
              reportError("Could not send place list");
            }
          );
        }
        sendNext();
      },
      function () {
        reportError("Could not send place list");
      }
    );
  }

  function readVenueCache() {
    var cache;
    try {
      cache = JSON.parse(get(STORAGE.VENUE_CACHE) || "null");
    } catch (error) {
      remove(STORAGE.VENUE_CACHE);
      return null;
    }
    if (
      !cache ||
      typeof cache.createdAt !== "number" ||
      !isFinite(cache.createdAt) ||
      !Array.isArray(cache.venues) ||
      cache.venues.length > MAX_VENUES ||
      Date.now() - cache.createdAt > VENUE_CACHE_DURATION_MS ||
      Date.now() < cache.createdAt
    ) {
      return null;
    }
    for (var index = 0; index < cache.venues.length; index += 1) {
      var venue = cache.venues[index];
      if (
        !venue ||
        !validVenueId(venue.id) ||
        typeof venue.name !== "string"
      ) {
        remove(STORAGE.VENUE_CACHE);
        return null;
      }
    }
    return cache.venues;
  }

  function writeVenueCache(venues) {
    try {
      set(
        STORAGE.VENUE_CACHE,
        JSON.stringify({ createdAt: Date.now(), venues: venues })
      );
    } catch (error) {
      // A cache write failure must not prevent the fresh result from being shown.
    }
  }

  function fetchVenues(forceRefresh) {
    var token = get(STORAGE.ACCESS_TOKEN);
    if (!token) {
      reportError("Authorize in phone settings");
      return;
    }
    if (!forceRefresh) {
      var cachedVenues = readVenueCache();
      if (cachedVenues) {
        sendVenues(cachedVenues);
        return;
      }
    }
    getPosition(function (position) {
      var ll = position.coords.latitude + "," + position.coords.longitude;
      var url =
        API_BASE +
        "/venues/search?" +
        encodeForm({
          ll: ll,
          intent: "checkin",
          limit: MAX_VENUES,
          v: API_VERSION,
        });
      request(
        "GET",
        url,
        { Accept: "application/json", Authorization: "Bearer " + token },
        null,
        function (status, data) {
          if (status === 401) {
            remove(STORAGE.ACCESS_TOKEN);
            remove(STORAGE.VENUE_CACHE);
            reportError(apiError("place search", status, data));
            return;
          }
          var venues = data && data.response && data.response.venues;
          if (status !== 200 || !Array.isArray(venues)) {
            reportError(apiError("place search", status, data));
            return;
          }
          venues = venues.slice(0, MAX_VENUES);
          if (!venues.every(function (venue) {
            return venue && validVenueId(venue.id) &&
              typeof venue.name === "string";
          })) {
            reportError("Invalid place search response");
            return;
          }
          var venueList = venues.map(function (venue) {
            return {
              id: venue.id,
              name: venue.name || "Unnamed place",
            };
          });
          writeVenueCache(venueList);
          sendVenues(venueList);
        }
      );
    });
  }

  function readJson(key, fallback) {
    try {
      return JSON.parse(get(key) || JSON.stringify(fallback));
    } catch (error) {
      return fallback;
    }
  }

  function pruneTimelinePins(referenceTime) {
    var pins = readJson(STORAGE.TIMELINE_PINS, []);
    if (!Array.isArray(pins)) {
      pins = [];
    }
    pins = pins.filter(function (pin) {
      return pin && typeof pin.id === "string" &&
        typeof pin.time === "number" && isFinite(pin.time);
    });
    var now = new Date(referenceTime);
    var startOfYesterday = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - 1
    ).getTime();
    pins
      .filter(function (pin) {
        return pin.time < startOfYesterday;
      })
      .forEach(function (pin) {
        if (Pebble.deleteTimelinePin) {
          Pebble.deleteTimelinePin(pin.id);
        }
      });
    pins = pins.filter(function (pin) {
      return pin.time >= startOfYesterday;
    });
    set(STORAGE.TIMELINE_PINS, JSON.stringify(pins));
    return pins;
  }

  function addTimelinePin(venueName, checkedInAt) {
    var pins = pruneTimelinePins(checkedInAt);

    var pin = {
      id: "checkin-" + checkedInAt + "-" + Math.floor(Math.random() * 1000000),
      time: new Date(checkedInAt).toISOString(),
      layout: {
        type: "genericPin",
        title: venueName,
        subtitle: "Checked in",
        tinyIcon: "system://images/LOCATION",
      },
    };
    if (Pebble.insertTimelinePin) {
      Pebble.insertTimelinePin(pin);
    }
    pins.push({ id: pin.id, time: checkedInAt });
    set(STORAGE.TIMELINE_PINS, JSON.stringify(pins));
  }

  function validVenueId(venueId) {
    // The watch stores 79 bytes plus a NUL; Foursquare identifiers are ASCII.
    return typeof venueId === "string" && /^[A-Za-z0-9_-]{1,79}$/.test(venueId);
  }

  function checkIn(venueId) {
    if (!validVenueId(venueId)) {
      reportError("Invalid place identifier");
      return;
    }
    var token = get(STORAGE.ACCESS_TOKEN);
    if (!token) {
      reportError("Authorize in phone settings");
      return;
    }

    var body = encodeForm({
      venueId: venueId,
      v: API_VERSION,
      broadcast: "private",
    });
    request(
      "POST",
      API_BASE + "/checkins/add",
      {
        Accept: "application/json",
        Authorization: "Bearer " + token,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
      function (status, data) {
        if (status === 401) {
          remove(STORAGE.ACCESS_TOKEN);
          remove(STORAGE.VENUE_CACHE);
          reportError(apiError("check-in", status, data));
          return;
        }
        if (status !== 200) {
          reportError(apiError("check-in", status, data));
          return;
        }

        var checkedInAt = Date.now();
        var responseVenue =
          data &&
          data.response &&
          data.response.checkin &&
          data.response.checkin.venue;
        try {
          addTimelinePin(
            (responseVenue && responseVenue.name) || "Checked in",
            checkedInAt
          );
        } catch (error) {
          // A Timeline/storage failure cannot undo a completed check-in.
          console.log("Could not update check-in Timeline");
        }
        send(messagePayload(COMMAND.CHECK_IN_SUCCESS, { VENUE_ID: venueId }));
      }
    );
  }

  function parseWebViewResponse(response) {
    if (!response) {
      return null;
    }
    var decoded;
    try {
      decoded = decodeURIComponent(response);
    } catch (error) {
      return null;
    }
    try {
      return JSON.parse(decoded);
    } catch (error) {
      // Older callback pages return a query string instead of JSON.
    }
    var match = /(?:^|[?#&])code=([^&]+)/.exec(decoded);
    try {
      return match ? { oauth_code: decodeURIComponent(match[1]) } : null;
    } catch (error) {
      return null;
    }
  }

  function claySetting(settings, key) {
    var setting = settings && settings[key];
    return setting && typeof setting === "object" ? setting.value : setting;
  }

  function openConfiguration() {
    pendingWebView = "configuration";
    clay.setSettings({
      CLIENT_ID: "",
      CLIENT_SECRET: "",
      REAUTHORIZE: false,
    });
    Pebble.openURL(clay.generateUrl());
  }

  Pebble.addEventListener("ready", function () {
    // Remove credentials persisted by versions prior to the transient-credential design.
    remove("foursquare.client_id");
    remove("foursquare.client_secret");
    try {
      pruneTimelinePins(Date.now());
    } catch (error) {
      // Timeline maintenance is optional; the watch must still receive READY.
      console.log("Could not prune check-in Timeline");
    }
    send(messagePayload(COMMAND.READY));
  });

  Pebble.addEventListener("appmessage", function (event) {
    if (
      event.payload[KEY.COMMAND] === COMMAND.READY ||
      event.payload[KEY.COMMAND] === COMMAND.FETCH_VENUES
    ) {
      fetchVenues(false);
    } else if (event.payload[KEY.COMMAND] === COMMAND.REFRESH_VENUES) {
      fetchVenues(true);
    } else if (event.payload[KEY.COMMAND] === COMMAND.CHECK_IN) {
      checkIn(event.payload[KEY.VENUE_ID]);
    }
  });

  Pebble.addEventListener("showConfiguration", function () {
    if (oauthCredentials && oauthReady) {
      // Consume the one pending authorization attempt. If the user returns to
      // Settings without completing it, the next open shows Clay for editing.
      oauthReady = false;
      beginAuthorization();
    } else {
      oauthCredentials = null;
      oauthReady = false;
      openConfiguration();
    }
  });

  Pebble.addEventListener("webviewclosed", function (event) {
    var kind = pendingWebView;
    pendingWebView = null;
    console.log(
      "WebView closed: kind=" +
        kind +
        ", response=" +
        (event.response ? "present" : "empty")
    );
    if (kind === "configuration") {
      if (!event.response) {
        return;
      }
      var settings;
      try {
        settings = clay.getSettings(event.response, false);
      } catch (error) {
        reportError("Invalid settings");
        return;
      }
      var clientId = String(claySetting(settings, "CLIENT_ID") || "").trim();
      var clientSecret = String(
        claySetting(settings, "CLIENT_SECRET") || ""
      ).trim();
      var reauthorizeValue = claySetting(settings, "REAUTHORIZE");
      var reauthorize =
        reauthorizeValue === true ||
        reauthorizeValue === 1 ||
        reauthorizeValue === "true" ||
        reauthorizeValue === "1";
      var credentialsEntered = Boolean(clientId || clientSecret);
      if (get(STORAGE.ACCESS_TOKEN) && !reauthorize && !credentialsEntered) {
        return;
      }
      if (!clientId || !clientSecret) {
        console.log("OAuth not started: credentials are missing");
        reportError("Credentials are required");
        return;
      }
      remove(STORAGE.ACCESS_TOKEN);
      oauthCredentials = { clientId: clientId, clientSecret: clientSecret };
      oauthReady = true;
      console.log("Configuration accepted; open Settings again to start OAuth");
      return;
    }

    var value = parseWebViewResponse(event.response);
    if (kind === "oauth" && value &&
      typeof value.oauth_code === "string" && value.oauth_code) {
      exchangeCode(value.oauth_code);
    } else if (kind === "oauth" && event.response) {
      oauthCredentials = null;
      oauthReady = false;
      reportError("Authorization code missing");
    } else if (kind === "oauth") {
      oauthCredentials = null;
      oauthReady = false;
    }
  });
})();
