# Rspack control: remote singleton and two HTTP failures

This is a browser comparison for [Vite PR #1618](https://github.com/module-federation/vite/pull/1618), not a claim that Rspack has the Vite log-level bug. It uses two real Rspack bundles and the Enhanced Module Federation Rspack plugin (not Rspack's built-in plugin or the Rsbuild wrapper).

## Run

With Node.js 24 and npm:

```sh
npm ci
npx playwright install chromium --only-shell
npm test
RSPACK_MODE=development npm test
```

If Chromium is already installed, set `CHROMIUM=/absolute/path/to/chromium`. The process binds only to localhost on ephemeral ports, builds in a temporary directory, and starts a fresh browser context for every scenario. No external URL is contacted by the fixtures. To write raw JSON without npm's script banner and capture the browser views:

```sh
PROOF_DIR=proof node compare.cjs > evidence.json
```

The optional screenshots show the actual host output, with an overlay populated from Playwright's already-recorded HTTP and console events. The overlay is added after the observation and does not change it.

## Inspect live in native DevTools

Run `node serve-live.cjs` and open one of the printed host URLs in Chrome with its Console and Network tabs. The pages are unmodified fixtures; no diagnostic overlay is injected. Use a fresh tab for each scenario and press Ctrl+C in the terminal to stop all fixture servers. Scripts can set `LIVE_READY_FILE` for JSON of the live URLs.

## What it tests

Both applications provide a real `shared-probe` package and share it as a singleton using `version-first`. The host provides version 1.0.0, the remote version 2.0.0. The host actually imports the package and displays its exported marker. The HTTP server controls real asset failures; no share-scope or runtime function is stubbed.

| Scenario | HTTP evidence | Host output | Browser diagnostics |
| --- | --- | --- | --- |
| Healthy control | Manifest, remote entry and provider chunk return 200 | `remote 2.0.0` | No warning or error |
| Missing remote container | Manifest 200, remote entry 503 | `host 1.0.0` | Chromium's network error for the failed resource; no share-bridge error |
| Selected remote provider unavailable | Manifest and remote entry 200; the provider chunk named in the manifest returns 503 | No render | Chromium's network error and the fixture's `HOST_BOOTSTRAP_REJECTED` with the chunk-load rejection |

Passing assertions confirm the HTTP failures actually ran and the expected host outcome occurred. The app's bootstrap log is added by the fixture to make the real promise rejection visible; it is not a Module Federation diagnostic. The same outcomes were observed with production and development compilation (minification disabled). See [production evidence](evidence.json) and [development evidence](evidence-development.json) for exact dependency versions, Chromium version, network status codes and console records.

The missing-container case falls back before the remote provider can be used. The missing-provider-chunk case did not fall back after selecting that provider. Neither case emitted Vite's generated `Failed to bridge external shared module` diagnostic. These results cover the specific Rspack/Enhanced versions and setup in this directory, not every Rspack or Rsbuild configuration.
