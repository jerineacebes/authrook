# AuthRook website

The public landing page is a static Cloudflare Worker named `authrook-site`.
Only `authrook.com` is bound as a custom domain. The website does not run
Core, Studio or the demo. Its Studio illustrations are the synthetic PNGs
from the public documentation. Geist is self-hosted under the SIL Open Font
License included in `public/geist-license.txt`.

## Build and check

From the repository root with the project Node version and dependencies installed, run

```sh
node --test website/site.test.mjs
```

This builds `dist/website` and runs the Node DOM tests. To build without tests,
run `node website/build.mjs`. The build uses an explicit file list and refuses
unexpected output files. Keep the site independent of application configuration,
local databases and credentials.

## Deploy

In Cloudflare Workers & Pages, open the existing `authrook-site` Worker and
upload the contents of `dist/website` as static assets at the root. Include
`_headers` and choose `404-page` for missing routes. Keep the production
domain binding. Never upload the repository or the parent `dist` directory.

Check the HTTPS homepage and its security headers, the HTTP redirect, static
assets and an unknown URL with an HTTP client. For rollback select a known
working version under the Worker's deployments. For the first deployment,
remove only this Worker's custom domain binding to take the site offline.
No application migration, DNSSEC or nameserver changes are needed.
