# Third-party components

The TypeScript adapter and build scripts use the repository's MIT license.
The compiled distribution also contains the following upstream software,
whose original licenses are included in `dist/licenses/`:

| Component                           | Source                                                |
| ----------------------------------- | ----------------------------------------------------- |
| Idris 2 0.8.0                       | https://github.com/idris-lang/Idris2                  |
| Chez Scheme 10.4.1                  | https://github.com/cisco/ChezScheme                   |
| nanopass, used when building Chez   | https://github.com/nanopass/nanopass-framework-scheme |
| Zuo, used when building Chez        | https://github.com/racket/zuo                         |
| zlib                                | Chez's pinned zlib submodule                          |
| LZ4                                 | Chez's pinned lz4 submodule                           |
| Emscripten 4.0.22 generated runtime | https://github.com/emscripten-core/emscripten         |

Exact upstream commits and build inputs are recorded in `dist/build-info.json`.
