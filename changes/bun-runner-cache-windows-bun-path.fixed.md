The Windows hook runner now caches the resolved Bun path under `~/.memindex/run/bun-path` so subsequent hooks avoid running `where.exe` on every invocation.
