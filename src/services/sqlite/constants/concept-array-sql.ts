/**
 * Read o.concepts as a JSON array for json_each. Keep arrays as they are,
 * wrap JSON strings and legacy plain strings as one element, and wrap
 * malformed JSON so it cannot fail the query. Both keyword filtering and
 * session context use this expression to match the same notes.
 */
export const CONCEPT_ARRAY_JSON_SQL = `CASE WHEN json_valid(o.concepts) THEN CASE
    WHEN json_type(o.concepts) = 'array' THEN o.concepts
    WHEN json_type(o.concepts) = 'text' THEN json_array(json_extract(o.concepts, '$'))
    ELSE json_array(o.concepts) END ELSE json_array(o.concepts) END`;
