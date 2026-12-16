Always close the stdio transport in a `finally` block during the worker's MCP loopback self-check so a connect timeout or error does not leave an orphaned MCP child process running.
