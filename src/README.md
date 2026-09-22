# Source layout

- `c/swarm_checkin.c` is the Pebble C watch application. It displays up to ten nearby venues and checks in with a long press of Select.
- `pkjs/index.js` is the PebbleKit JS companion. It owns OAuth, phone geolocation, Foursquare v2 calls, a bounded five-minute venue cache, and best-effort local Timeline pins. Long-press Down bypasses the venue cache.
- `pkjs/config.json` defines the offline Pebble Clay settings screen for the client ID and client secret. Credentials are held in memory only during OAuth. After saving credentials, open Settings a second time to launch authorization; Pebble only permits a configuration WebView to open from that Settings event. Reopening Settings after an incomplete authorization discards the transient credentials and returns to Clay so they can be corrected.
- Deploy `web/callback/` and register the public URI of it as the redirect URI in the user's Foursquare developer project as well as variable `REDIRECT_URI` in `pkjs/index.js`. Foursquare appends `code` as a query parameter; this page converts it to the `pebblejs://close#...` fragment that Pebble forwards to PKJS.

The Pebble app manifest declares both `location` and `configurable`, and maps the Clay setting keys in the supplied root `package.json`.

# License

```
Copyright (C) 2026 sonohen
Released under the MIT License
https://opensource.org/licenses/mit-license.php
```

See [LICENSE](../LICENSE).
