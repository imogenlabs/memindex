let override: (() => boolean) | null = null;

export function getClaudeFallbackReadinessOverride(): (() => boolean) | null {
  return override;
}

export function setClaudeFallbackReadinessForTesting(check: (() => boolean) | null): (() => boolean) | null {
  const previous = override;
  override = check;
  return previous;
}
