`ServerClient.addObservation` and `POST /v1/memories` now strip `<private>` tags and redact secrets from content and metadata, rejecting private-only content before HTTP or database writes.
