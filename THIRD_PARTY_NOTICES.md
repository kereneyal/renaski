# Third-party notices

Renaski uses open-source software. Copyright belongs to the respective authors. This summary does not replace the complete texts in `third-party/licenses/`.

## Upstream source

Renaski includes work derived from an earlier open-source project.

- Source: https://github.com/applypack/applypack, at commit `05a0a69fb310d75244a5034655c9a859110487ac` (2026-10-19, v2.63.12)
- License: MIT, Copyright (c) 2026 Nazar Boyko, kept verbatim in [LICENSE](./LICENSE)

## Assets and libraries in this source tree

- Liberation Sans: SIL Open Font License 1.1, see `src/resume/fonts/LICENSE-liberation.txt`
- Inter: SIL Open Font License 1.1, see `src/web/public/fonts/LICENSE-Inter.txt`
- Noto Sans Devanagari: SIL Open Font License 1.1, see `src/web/public/fonts/LICENSE-NotoSansDevanagari.txt`
- Noto Sans Hebrew 3.001: SIL Open Font License 1.1, see `src/web/public/fonts/noto-sans-hebrew/OFL.txt`
- Lucide icons: ISC, see `src/web/LICENSE-lucide.txt`
- docx-preview: Apache-2.0, see `src/web/public/vendor/LICENSE-docx-preview.txt`
- JSZip: used under MIT, see `src/web/public/vendor/LICENSE-jszip.md`
- Renaski application icon: not covered by the MIT license; see `third-party/licenses/app-icon-rights.txt`
- Renaski name, symbol and wordmarks: not covered by the MIT license; see [BRANDING.md](./BRANDING.md)

Npm dependencies are not stored here. `package-lock.json` pins them, and `npm run sbom` lists them with their licenses.

## Reference implementation consulted for Job Discovery

The candidate-facing Job Discovery module (`src/discover/`) and the expanded
`il-product` starter-pack catalog (`src/starter-packs/catalog.json`) were
informed by the open-source reference implementation:

- **israel-job-search** — https://github.com/ahiraz/israel-job-search
  (inspected at commit `7e3a2a8a21c7bea967ddccf6812163ee45adc2f2`, MIT License,
  Copyright (c) 2026 Ahiraz)
- **jobsworm** (upstream project acknowledged by `israel-job-search`) —
  https://github.com/baldiga/jobsworm (MIT License, Copyright (c) 2026
  Yehonatan Baldiga)

No Python source code was copied verbatim. Domain concepts—whole-word and
wildcard (`*`) title matching, primary-location-first Israel filtering,
BrokenRun threshold protection, and verified public non-Comeet ATS board slugs
for Israeli tech employers—were re-implemented in TypeScript to conform to
Renaski's architecture, Prisma schema, and source policy.

```text
MIT License

Copyright (c) 2026 Ahiraz
Copyright (c) 2026 Yehonatan Baldiga

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Components of the desktop package

The macOS package also redistributes these components. The packages are attached to the [v2.64.0 release](https://github.com/kereneyal/renaski/releases/tag/v2.64.0); none is stored in the source tree.

| Component | Recorded version | License |
| --- | --- | --- |
| PostgreSQL | 16.16 | PostgreSQL |
| OpenSSL | 3.5.9 | Apache-2.0 |
| ICU | 68.2 | ICU |
| MIT Kerberos 5 | 1.22.3 | MIT Kerberos notice |
| libxml2 | 2.15.4 | MIT |
| libedit | derived 20260512-3.1 | BSD-3-Clause |
| GNU libiconv | 1.19 | LGPL-2.1-or-later |
| libuuid | unresolved | BSD-3-Clause |
| zlib | 1.4 | Zlib |
| Zstandard | 1.5.7 | BSD-3-Clause option recorded |
| LZ4 | 1.11.1 | BSD-2-Clause |
| Mantle | pinned commit | MIT |
| ReactiveObjC | 3.1.0 | MIT |
| Squirrel.Mac | pinned commit | MIT |
| FFmpeg | pinned Chromium commit | LGPL-2.1-or-later |
| Noto Sans Hebrew | 3.001 | SIL Open Font License 1.1 |
| SwiftShader | pinned Chromium commit | Apache-2.0 |
| Electron and Chromium | 45.8.2 and 156.0.8078.159 | bundled upstream notices |

## Before binary distribution

For the two v2.64.0 images, as for v2.63.12, the owner attested the LGPL compliance method and accepted the risk of redistributing the EnterpriseDB archive. Neither is an independent legal opinion or a vendor approval. Any other build needs its own review:

- resolve or conservatively document libuuid;
- include complete Electron and Chromium notices;
- regenerate the npm report from the final lockfile;
- verify every version and digest after the final build.

These images are published as the [v2.64.0 release](https://github.com/kereneyal/renaski/releases/tag/v2.64.0); the [v2.63.12 release](https://github.com/kereneyal/renaski/releases/tag/v2.63.12) stays available.

The packaged application uses Electron's Chromium FFmpeg build. The repository now pins corresponding-source inputs and includes replacement tooling and instructions. A separate replacement experiment is not part of this source.

Noto Sans Hebrew 3.001 is included under the SIL Open Font License 1.1. The owner decision and asset register bind the approval to exact files and digests. Other Quantum Sphinx assets are not covered by that decision unless they are named explicitly.
