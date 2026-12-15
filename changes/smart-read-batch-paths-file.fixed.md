Pass batch source file paths to `tree-sitter query` via `--paths` instead of command-line arguments so large batches of small files do not hit OS argv limits.
