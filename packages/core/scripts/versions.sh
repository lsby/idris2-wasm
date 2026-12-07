#!/usr/bin/env bash
# Keep these source revisions synchronized with the release provenance.
IDRIS_REVISION=15a3e4e70843f7a34100f6470c04b791330788df
CHEZ_REVISION=e95a7efbafa2cf3bd5343ea542e6bc909a7ab2c4
EMSCRIPTEN_VERSION=4.0.22
EMSDK_REVISION=15915cad554b707837024dc2758b6a1c5b94b036
# Native checker toolchain (scripts/fetch-native-toolchain.sh): portable-idris2 Core builds of the
# same Idris and Chez revisions, linked against glibc 2.28. The SHA-256 pins the exact archive.
PORTABLE_IDRIS2_URL=https://github.com/one-click-run/portable-idris2/releases/download/toolchain
PORTABLE_IDRIS2_LINUX_X86_64_SHA256=f044b3944738ac06377ab5edd14faf19ab085a1099029e8fb12aef7251475083
PORTABLE_IDRIS2_LINUX_AARCH64_SHA256=722b874b28aafc35131f15e14b51b0642e0e28e6495f281dd0459ae93a2fdc6d
PORTABLE_IDRIS2_WINDOWS_X86_64_SHA256=af7898bbad75c23e1432f4d75892de201e08a5890e5a15b49a610e807bb52cf3
