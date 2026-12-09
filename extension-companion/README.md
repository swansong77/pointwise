# PointWise Companion Extension

Unified cross-browser extension combining **Checkout Advisor**, **Cards / Offers / Statements / Credits** (`extension-offers/`), and **Loyalty Sync & Auto-Login** (`extension/`) in one symlink-free package (`Chrome`, `Edge`, `Firefox`, `Safari`).

See [`docs/v2/POINTWISE_COMPANION.md`](../docs/v2/POINTWISE_COMPANION.md) for architecture, privacy model (`merchants.generated.ts` local host filtering), and permissions.

## Build

```bash
bash extension-companion/build.sh
# or from repo root:
make companion-build
```

- **Chrome / Edge / Safari MV3:** Load `extension-companion/dist` unpacked (or wrap with `xcrun safari-web-extension-converter extension-companion/dist` for Safari).
- **Firefox (`sidebar_action` + Gecko ID):** Load `extension-companion/dist-firefox/manifest.json` in `about:debugging`.
