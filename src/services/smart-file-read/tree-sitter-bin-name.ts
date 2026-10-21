export function treeSitterBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'tree-sitter.exe' : 'tree-sitter';
}
