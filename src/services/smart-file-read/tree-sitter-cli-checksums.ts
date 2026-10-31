export const TREE_SITTER_EXECUTABLE_SHA256: Readonly<Record<string, Readonly<Record<string, string>>>> = {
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

export function pinnedTreeSitterExecutableSha256(
  version: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  return TREE_SITTER_EXECUTABLE_SHA256[version]?.[`${platform}-${arch}`];
}
