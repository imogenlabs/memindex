export const TREE_SITTER_EXECUTABLE_SHA256: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "0.27.2": {
    "darwin-arm64": "755fe1c7067fe2b0794f849fcb9c2d3deee503245b1bed645d694edd189a1ede",
    "darwin-x64": "12a3e817ec17fc5db2961e53287f3912ea467c14493a6d311e18310a7d409b65",
    "linux-arm": "687494767799fd6720671c870eb3ba257c01277a335c6755d57cb686262a170a",
    "linux-arm64": "fb5737925d182e7e314978cbf166dfea9274de6a465efa751be72f422956e9c5",
    "linux-ppc64": "3cabac2b424a6bc41b0052317f2ebfbec6b9109b44e654a2f503b265902cad2b",
    "linux-x64": "a658dfc7704d6595a3d2f50eba2590f5919ecd54beedf978ba9888ec914fec1f",
    "win32-arm64": "ce03c42cf03de305a650bcae06612cfc1e7f17b2bf2bbc24eee518b89433f607",
    "win32-ia32": "b55a8d8f05fad8c48c6e2c84c22773cb10244c4b808771ca059743e1d515ffad",
    "win32-x64": "f0740c74b044e2a1fe91f30409a2e8028a3daf8d553572ebb9b572d7ef81f998",
  },
  "0.27.1": {
    "darwin-arm64": "470aa2d72494ba665f8d0067bd6053f45668d45e7e0283e80cfc671488434457",
    "darwin-x64": "835c6f1d1b97415a3df8360bb777c82c908642ff8bf0a986942039e80ace00b5",
    "linux-arm": "f430e8ea27e6ccc919d07ca3702cae2d3cf79fee6128e47a8f395a87530958db",
    "linux-arm64": "e4d92efdcf494251ca4d5d97ae1b62a80b48a1a4a954ec94bae01b2a58030ba4",
    "linux-ppc64": "ff840c120d709263b335ed760301be48362903017a786815e2c6310bde23d3d3",
    "linux-x64": "6de5f5c0f6d2e281ad2643d3874b66cf240fa77140c5346b670889483982b0c7",
    "win32-arm64": "2a7959aa8434f36f67f830d703a8b4cac71bb534e8fe175baadf28577347efa2",
    "win32-ia32": "02e6de610b489a88a0a8c85b2874606a4ecb1da5b74448beecda3b88ee7867a6",
    "win32-x64": "53f61ab94c9fd52b0916f2e998172b46fcd7b646e27f4e9f803a350b624db4a8",
  },
  "0.26.9": {
    "darwin-arm64": "01f07ce8820a478eec92f6b5d058c98e21dd258f1d8eac43c4eb765330c9ab9e",
    "darwin-x64": "35d94440563f355eedb73c80295adea01dab2a732d4f8c7852c0b2703db09fcd",
    "linux-arm": "d07200c73af76d6afe6fc42fcaad8091430208bbf1d33e60252a7147d8a7e43c",
    "linux-arm64": "0dbc9e41f374a4310d560bcd6ff886dc9d23f40ba7b014ebb6df498f788a1505",
    "linux-ppc64": "923f4600d4bed9779bec698dbf29e7fae2b64343c8795cd505b67235df2249fb",
    "linux-x64": "ca9a7bf542473e956aab7d69e2154a60e4b4ac9f8eaf56f248692fc6d340efa4",
    "win32-arm64": "ffcff3313976e3edb3c275be286ba01c887774d510e1cd48bc8f8e4fdb16b20c",
    "win32-ia32": "15a4049b455aa6504c37e0dced0284eada9028cf306acc61b0a3afab484840e7",
    "win32-x64": "cdeb1148a57c1b539d626ac032b34560d8910d10a1fc0159b362b00349d0813a",
  },
};

// The `<os>-<arch>` part of the release asset name tree-sitter-cli's install.js
// picks, per `${process.platform}-${process.arch}`. Keep it in step with the
// digest table above: a platform with a digest and no entry here cannot use
// the direct download.
const TREE_SITTER_RELEASE_ASSET_TARGET: Readonly<Record<string, string>> = {
  "darwin-arm64": "macos-arm64",
  "darwin-x64": "macos-x64",
  "linux-arm": "linux-arm",
  "linux-arm64": "linux-arm64",
  "linux-ppc64": "linux-powerpc64",
  "linux-x64": "linux-x64",
  "win32-arm64": "windows-arm64",
  "win32-ia32": "windows-x86",
  "win32-x64": "windows-x64",
};

/**
 * Where tree-sitter publishes the gzipped executable of a tree-sitter-cli
 * version for this machine: the URL install.js downloads. Undefined for a
 * platform install.js has no asset for.
 */
export function treeSitterReleaseAssetUrl(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  const target = TREE_SITTER_RELEASE_ASSET_TARGET[`${platform}-${arch}`];
  return target && `https://github.com/tree-sitter/tree-sitter/releases/download/v${version}/tree-sitter-${target}.gz`;
}

export function pinnedTreeSitterExecutableSha256(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  return TREE_SITTER_EXECUTABLE_SHA256[version]?.[`${platform}-${arch}`];
}

/**
 * A build of the same tree-sitter-cli release that runs on older glibc. The
 * release assets above are built on Ubuntu 24.04 and link against GLIBC_2.39
 * (pidfd_spawnp, pidfd_getpid), so they cannot run on Ubuntu 22.04, Debian 12
 * or RHEL 9 (#4758), and upstream builds only on GitHub-hosted runners
 * (tree-sitter/tree-sitter#5221, #4174). conda-forge builds the same version
 * against glibc 2.17 and links only system libraries (libc, libm, libdl,
 * libpthread, librt, libgcc_s).
 */
export interface GlibcCompatibleTreeSitterBuild {
  /** The conda-forge package (.conda: a stored zip holding pkg-*.tar.zst). */
  url: string;
  /** SHA-256 of the .conda file, as conda-forge publishes it. */
  archiveSha256: string;
  /** SHA-256 of bin/tree-sitter inside the package. */
  executableSha256: string;
}

// Each archive digest matches the sha256 the anaconda.org API lists for that
// file; each executable digest is of bin/tree-sitter extracted from it.
export const GLIBC_COMPATIBLE_TREE_SITTER_BUILDS: Readonly<Record<string, Readonly<Record<string, GlibcCompatibleTreeSitterBuild>>>> = {
  "0.26.9": {
    "linux-arm64": {
      url: "https://conda.anaconda.org/conda-forge/linux-aarch64/tree-sitter-cli-0.26.9-h4f14f73_0.conda",
      archiveSha256: "9a7751d55e419d411fcbc3155f79773321b1858e02f39bf8ec989cc306f77326",
      executableSha256: "eb4f706458f38b9aeef229747f4f5c3cb389beab422506a5547af76a34845ed7",
    },
    "linux-x64": {
      url: "https://conda.anaconda.org/conda-forge/linux-64/tree-sitter-cli-0.26.9-hc7555a6_0.conda",
      archiveSha256: "c940aa36efa86533720ad636579103ab88aa366ef0b332ac9e53cfde8c0f0e2d",
      executableSha256: "0afa5aa43bdfd4b2ccc6f0f94f00c1ef855a22d77d32dd1cf3e30aee27988bd8",
    },
  },
};

/** The glibc-compatible build of a tree-sitter-cli version for this machine, if any. */
export function glibcCompatibleTreeSitterBuild(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): GlibcCompatibleTreeSitterBuild | undefined {
  return GLIBC_COMPATIBLE_TREE_SITTER_BUILDS[version]?.[`${platform}-${arch}`];
}
