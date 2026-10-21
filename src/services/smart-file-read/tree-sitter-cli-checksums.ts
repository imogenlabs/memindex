export const TREE_SITTER_EXECUTABLE_SHA256: Readonly<Record<string, Readonly<Record<string, string>>>> = {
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
