export function isToolSkipped(toolName: string, skipToolsSetting: string | undefined): boolean {
  if (!skipToolsSetting) return false;
  const skipTools = new Set(
    skipToolsSetting.split(',').map(tool => tool.trim().toLowerCase()).filter(Boolean)
  );
  return skipTools.has(toolName.toLowerCase());
}
