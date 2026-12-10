Fixed smart unfold block-comment scanning so `/*` inside an earlier string literal cannot overwrite the actual comment opener and pull unrelated code into the unfolded symbol.
