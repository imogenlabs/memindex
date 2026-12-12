Date bound parsing now rejects numeric epoch values outside the valid JavaScript Date range with 400 INVALID_DATE instead of passing an invalid Date to database queries.
