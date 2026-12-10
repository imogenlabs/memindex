Smart file unfold now locates the actual opening `/*` of preceding block comments so bare globs like `src/*.c` stay inside the comment and code-bearing openers starting with `*` stay out.
