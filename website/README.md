# AuthRook website

The private `website` npm workspace generates static files for authrook.com.
Astro renders the content. Tailwind and Geist provide the styling. The site
does not call Core, Studio or a project database. Studio images come from
synthetic documentation fixtures. Geist ships with its SIL license.

## Develop and verify

Use Node 22.13+ on 22.x or Node 24. Run these commands at the repository root.

```sh
npm ci --ignore-scripts
npm run dev -w website
```

The root dev command is for the authentication demo. Use these checks separately.

```sh
npm run check -w website
node --test website/site.test.mjs
npm test
node website/build.mjs
```

The standalone build writes to `dist/authrook-site/`. Use it when other package
artifacts already occupy `dist/`. The VPS command below intentionally refuses
mixed output. Tests build into fresh temporary directories, check page content,
exercise controls with JSDOM and serve the generated files over loopback HTTP.
They measure encoded media and gzip estimates for text. They do not measure
GPU rendering, actual transfers or frame rates.

## Artwork and motion

The original Blender source is `website/art/rook.py`. To regenerate the editable
local scene, GLB and three transparent WebP images, use Blender 5.2 in an
isolated process from the repository root. This replaces the generated artwork
and the ignored local `website/art/rook.blend`. Save hand edits separately.

```sh
blender --background --factory-startup --python-exit-code 1 --python website/art/rook.py
```

Keep the parent names and numeric lift properties synchronized with
`src/scenes/rook.ts`. The desktop renderer uses a single canvas and ScrollTrigger.
The poster remains visible until a frame renders. At widths up to 800px or
with a coarse primary pointer, only lightweight CSS motion runs. Reduced
motion and the in-memory toggle leave both poses readable as stills.
Keep model requests same-origin. The Astro layout derives the HTML policy
from the first line of `response-headers.txt`. Framing restrictions must be
sent by the HTTP server.

## VPS delivery

1. In a fresh checkout run `npm ci --ignore-scripts` and `npm run build`.
   The output is `dist/`. Use a fresh release directory for each build so
   previous hashed files cannot accumulate. Keep the project and editable
   source outside the served directory.
2. Stage only the output on the static host for authrook.com. Use the existing
   HTTPS gateway. Configure the response headers in `website/response-headers.txt`
   on successful and error responses. Serve HTML and unversioned assets with
   revalidation. Only fingerprinted files under `/_astro/` can be immutable.
   Map GLB to `model/gltf-binary`, WebP to `image/webp`, WOFF2 to `font/woff2`
   and serve scripts and styles with their correct MIME types.
3. Serve the root index and use `404.html` with status 404 for unknown paths.
   Check these routes, headers, local assets and the HTTP to HTTPS redirect.
   Confirm the homepage contains the Quick Start anchor. Keep a copy of the
   previous release and gateway settings before switching the active directory.
4. After an authorized switch, repeat the HTTP checks. For rollback restore
   the previous release and headers together. No database migration, Studio
   exposure or application release is required.
