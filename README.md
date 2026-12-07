# Module Federation: remote share fails, host fallback and diagnostics

Browser evidence for [Module Federation Vite PR #1618](https://github.com/module-federation/vite/pull/1618). Both fixtures build actual host and remote apps. HTTP 503 cases isolate failure of the container entry, the remote shared chunk, and both remote and local shared chunks.

**End-to-end result:** Vite 1.25.3 and the initial PR revision emit a bridge error even when the host renders with its local share. Updated PR revision `c41b5f6` emits a **bridge warning** after that fallback succeeds. If the local chunk also fails, it still emits a **bridge error** and the host does not render. The [separate controlled browser fixture](#warning-regression-test-controlled-browser-fixture) tests an already cached fallback.

| Case | HTTP fault | Vite release / initial PR | Updated Vite PR | Enhanced Rspack |
| --- | --- | --- | --- | --- |
| Healthy | Manifest 200, entry 200, shared chunk 200 | Renders remote 2.0.0, no bridge error | Same | Renders remote 2.0.0 |
| Entry unavailable | Manifest 200, entry 503 | Renders host 1.0.0; no application bridge error | Same | Renders host 1.0.0; no application bridge error |
| Shared chunk unavailable | Manifest 200, entry 200, shared chunk 503 | Renders host 1.0.0; **application bridge error** | Renders host 1.0.0; **bridge warning** | Host bootstrap rejects; no render; no Vite bridge diagnostic |
| Both shared chunks unavailable | Remote and local shared chunks both return 503 | No render; bridge error | No render; bridge error | Not tested |

Browser network errors are counted separately from application diagnostics. Vite also reports the underlying remote initialization error and a rejected dynamic import in the shared-chunk case. The finding is not that all errors are false, or that the remote works. On the original version the **local host renders** while Vite emits a second, bridge-specific error. The initial PR only handled an existing cache entry. In the reproduced rejection, runtime initialization failed before selecting a provider and before the host had seeded its local share. The update delays only the bridge diagnostic on the deferred path; it does not change provider selection or hide the runtime or HTTP error.

## Proof

- [Live browser recording](live-devtools.mp4): continuous capture of Chrome DevTools connected to the running Chromium page. The real host is on the left and the native Console on the right. **00:00–00:13.9: Vite reproduction. 00:13.9–00:25.8: Rspack comparison.** The header identifies the fixture without covering or altering the browser recording.
- Vite: [verified end-to-end fix at c41b5f6](evidence/vite-end-to-end-fix-c41b5f6.ndjson), [npm release evidence](evidence/vite-npm-release.ndjson), [exact upstream base](evidence/vite-upstream-base-9e5c576.ndjson), [initial PR head](evidence/vite-upstream-pr-873d95c.ndjson), [native Console screenshot](proof/vite-console.png).
- Enhanced Rspack: [production evidence](rspack/evidence.json), [development evidence](rspack/evidence-development.json), [native Console screenshot](proof/rspack-console.png).

Tested with Chromium 158.0.8127.0. Vite 8.2.4, plugin 1.25.3 and runtime-core 2.9.6. Source base `9e5c5765ba1f65d07453086988e807f86c85ca19`; initial PR head `873d95cc87aa7d711e66dea7aaf4d428c41ebbe1`; verified fix `c41b5f654358d50c8d74f332e2a2e9d904ab1496`. The control used Rspack 2.1.7 with `@module-federation/enhanced/rspack` 2.9.6, not built-in Rspack federation or Rsbuild. Future versions and differently configured hosts may behave differently.

## Run locally

Node 24; both fixtures bind only to localhost. Install Chromium with Playwright, or set `CHROMIUM` to an existing executable. See [Rspack instructions](rspack/README.md) for running its two modes.

```sh
cd vite
npm ci
npx playwright install chromium --only-shell
npm run verify
```

By default Vite tests the released package. To compare source, build the chosen upstream checkout (`pnpm install --frozen-lockfile`, then `pnpm exec tsdown --no-dts`), and run the same fixture with `MF_VITE_PLUGIN=/absolute/path/to/checkout/lib/index.js REPRO_CASE=label node verify.mjs`. Set `PROOF_DIR=proof` to save screenshots. The current assertion expects the captured bridge log to be `error`; for the updated PR checkout at `c41b5f6` rerun with `EXPECT_BRIDGE=warning` (Playwright's level for `console.warn`). The both-chunks-fail control always expects a bridge error and no render. All checks require actual HTTP requests and actual rendered output, not merely log text.


### Open the live fixtures with DevTools

- **Vite:** in `vite/`, run `node live.mjs`, open `http://127.0.0.1:4173/?case=healthy` and open the browser Console. Then navigate to `http://127.0.0.1:4173/?case=provider-503`. The console logs the actual shared-chunk 503 and bridge error while the page shows `host-v1.0.0`.
- **Rspack:** in `rspack/`, run `node serve-live.cjs`. Open the printed healthy host URL, then the provider-503 host URL with the Console open. `not rendered` remains on the page and the fixture reports the genuine chunk-load rejection. Use Ctrl+C to stop the local test servers.

## Warning regression test (controlled browser fixture)

This is **not another end-to-end host repro**. It runs the bridge and pinned loader generated by the selected Vite plugin in Chromium. The harness explicitly supplies provider selection and cache state, and the provider's dynamic import really returns HTTP 503. It does not stub or print the bridge diagnostic: the generated bridge writes to the browser Console.

| Cache state at rejection | Upstream base `9e5c576` | Initial PR head `873d95c` |
| --- | --- | --- |
| Same host-owned fallback retained | Bridge error | **Bridge warning**; exact cached object retained |
| No local fallback | Bridge error | Bridge error |

Recorded Chromium output: [base](evidence/vite-warning-base-9e5c576.ndjson) and [PR head](evidence/vite-warning-pr-873d95c.ndjson). Use the same source-build instructions above, then:

```sh
# From vite/; paths are to the built source checkouts.
MF_VITE_PLUGIN=/absolute/path/to/pr/lib/index.js node warning.mjs
MF_VITE_PLUGIN=/absolute/path/to/base/lib/index.js node warning.mjs --expect-error
```

Add `--live` to either command to open the two printed localhost URLs in a browser with DevTools. In the retained-cache case the patched bridge logs `Shared "repro-shared": provider from "remote" failed to load; keeping the local fallback.` Chromium's separate network error for the 503 is expected. The video above shows the original end-to-end Error and the Rspack comparison, not this controlled Warning case or the updated PR run.
