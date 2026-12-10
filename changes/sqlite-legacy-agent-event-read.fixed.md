Reading previously stored SQLite agent events no longer fails when a legacy row has an `occurred_at_epoch` above the JavaScript Date ceiling, while new writes still reject out-of-range timestamps.
