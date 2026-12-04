# everything-wiki (Vibeclones mirror)

Builds of the **wiki** app from Puter's [Everything](https://github.com/HeyPuter/everything) project (MIT) that need no account. Puter's own copy asks you to sign in; these save everything in your browser instead.

- Latest: `/everything-wiki/latest/`
- A specific snapshot: `/everything-wiki/v<snapshot>/`
- Snapshot list: `/everything-wiki/versions.json`

The code is Puter's, built with the app's own vite build, with these differences:

- Pages load [`scripts/puter-local.js`](scripts/puter-local.js), a stand-in for Puter's SDK, instead of the SDK. Files and key-value data are saved in the browser (IndexedDB). AI, email, publishing, sharing and Puter's server code are not available.
- Pictures the app asks for at the site root point into the copy.
- A one-time notice says that data stays in the browser.

Clearing the site data of vibeclones.github.io erases what you saved here.

Upstream doesn't publish releases or version numbers, so each snapshot is named after the date and short hash of an upstream commit that touched `src/wiki`. These are not official releases. A scheduled workflow builds a new snapshot when the app changes upstream; older ones are built on request.
