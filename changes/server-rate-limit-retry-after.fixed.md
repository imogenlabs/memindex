Delay rate-limited server observation generation jobs by the provider's `Retry-After` wait (capped at 60 seconds) before redelivery instead of burning attempts inside the rate-limit window.
