export const FOREIGN_PYTHON_ENV_VARS = [
  'VIRTUAL_ENV',
  'PYTHONHOME',
  'PYTHONPATH',
  'CONDA_PREFIX',
  'CONDA_DEFAULT_ENV',
] as const;

export function stripForeignPythonEnv(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    for (const key of FOREIGN_PYTHON_ENV_VARS) {
      delete env[key];
    }
    return;
  }

  const targets = new Set<string>(FOREIGN_PYTHON_ENV_VARS.map(key => key.toLowerCase()));
  for (const key of Object.keys(env)) {
    if (targets.has(key.toLowerCase())) {
      delete env[key];
    }
  }
}
