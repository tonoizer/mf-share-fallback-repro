# Module Federation: remote share fails, host fallback and diagnostics

Browser evidence for [Module Federation Vite PR #1618](https://github.com/module-federation/vite/pull/1618). Both fixtures build actual host and remote apps. Two literal HTTP 503 scenarios isolate the remote container entry from its selected shared-provider chunk.

**Result:** This reproduces the Vite log while the host renders with its local share. The current PR does **not** change that outcome in this fixture. The Enhanced Rspack control does not show the same behavior.

| Case | Remote HTTP status | Vite release, upstream base and PR | Enhanced Rspack |
| --- | --- | --- | --- |
| Healthy | Manifest 200, entry 200, shared chunk 200 | Renders remote 2.0.0, no bridge error | Renders remote 2.0.0 |
| Entry unavailable | Manifest 200, entry 503 | Renders host 1.0.0; no application bridge error | Renders host 1.0.0; no application bridge error |
| Shared chunk unavailable | Manifest 200, entry 200, shared chunk 503 | Renders host 1.0.0; **application bridge error stays at error level**, also on PR head | Host bootstrap rejects; no render; no Vite bridge diagnostic |

Browser network errors are counted separately from application diagnostics. Vite also reports the underlying remote initialization error and a rejected dynamic import in the shared-chunk case. The finding is not that all errors are false, or that the remote works. It is that the **local host renders** while Vite emits a second, bridge-specific error. The PR only downgrades rejections if its stricter existing-local-cache guard is satisfied. This observation does not establish which guard predicate failed.

## Proof

- [Live browser recording](live-devtools.mp4): continuous capture of Chrome DevTools connected to the running Chromium page. The real host is on the left and the native Console on the right. **00:00–00:13.9: Vite reproduction. 00:13.9–00:25.8: Rspack comparison.** The header identifies the fixture without covering or altering the browser recording.
- Vite: [npm release evidence](evidence/vite-npm-release.ndjson), [exact upstream base](evidence/vite-upstream-base-9e5c576.ndjson), [exact PR head](evidence/vite-upstream-pr-873d95c.ndjson), [native Console screenshot](proof/vite-console.png).
- Enhanced Rspack: [production evidence](rspack/evidence.json), [development evidence](rspack/evidence-development.json), [native Console screenshot](proof/rspack-console.png).

Tested with Chromium 158.0.8127.0. Vite 8.2.4, plugin 1.25.3 and runtime-core 2.9.6. Source base `9e5c5765ba1f65d07453086988e807f86c85ca19`; PR head `873d95cc87aa7d711e66dea7aaf4d428c41ebbe1`. The control used Rspack 2.1.7 with `@module-federation/enhanced/rspack` 2.9.6, not built-in Rspack federation or Rsbuild. Future versions and differently configured hosts may behave differently.

## Run locally

Node 24; both fixtures bind only to localhost. Install Chromium with Playwright, or set `CHROMIUM` to an existing executable. See [Rspack instructions](rspack/README.md) for running its two modes.

```sh
cd vite
npm ci
npx playwright install chromium --only-shell
npm run verify
```

By default Vite tests the released package. To compare source, build the chosen upstream checkout (`pnpm install --frozen-lockfile`, then `pnpm exec tsdown --no-dts`), and run the same fixture with `MF_VITE_PLUGIN=/absolute/path/to/checkout/lib/index.js REPRO_CASE=label node verify.mjs`. Set `PROOF_DIR=proof` to save screenshots. The current assertion expects the captured bridge log to be `error`; for a candidate fix rerun with `EXPECT_BRIDGE=warning` (Playwright's level for `console.warn`). All checks require actual HTTP requests and actual rendered output, not merely log text.


### Open the live fixtures with DevTools

- **Vite:** in `vite/`, run `node live.mjs`, open `http://127.0.0.1:4173/?case=healthy` and open the browser Console. Then navigate to `http://127.0.0.1:4173/?case=provider-503`. The console logs the actual shared-chunk 503 and bridge error while the page shows `host-v1.0.0`.
- **Rspack:** in `rspack/`, run `node serve-live.cjs`. Open the printed healthy host URL, then the provider-503 host URL with the Console open. `not rendered` remains on the page and the fixture reports the genuine chunk-load rejection. Use Ctrl+C to stop the local test servers.
