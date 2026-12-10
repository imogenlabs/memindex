Hook stdin readers now skip intermediate JSON parse attempts on chunks that cannot finish a JSON object or array, avoiding quadratic overhead on large tool results.
