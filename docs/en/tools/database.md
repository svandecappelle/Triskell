---
title: "Test database"
description: "Follow the tables and data of a PostgreSQL database while the tests run."
---

# Test database

The **SQL** tab of the bottom panel (or **Go > Database (SQL)**) shows the tables and contents of a PostgreSQL database running in Docker, on your machine or on the remote folder's server. It refreshes every 2 seconds: you can watch the data change during a test, or at a breakpoint.

- **Container**: the one belonging to the open folder is selected by itself as soon as it starts, if it comes from its `docker compose` or if its name contains the folder's (`postgres_blog`, `blog-db-1`). Others are chosen from the list, as when there is a doubt. Triskell uses the container's `psql` and its `POSTGRES_USER` and `POSTGRES_PASSWORD` variables: no port or password to give.
- **Contents**: 200 rows per page, sorted by clicking a header, full value (formatted JSON) by clicking a cell.
- **Query**: one at a time, run with Ctrl+Enter, 1,000 rows and 10 seconds at most. The view is read-only; to change the database, the terminal button opens `psql`.
- **Transactions**: what a test writes in a transaction is only visible after its `COMMIT`. The view reports transactions in progress, and locked tables.
- If refreshing disturbs a test that is sensitive to locks, untick **Follow** or switch tabs.

## Database outside a container

For a database outside a container, or a container whose user is not the one in `POSTGRES_USER`, give the `psql` command in the settings, global or of the project:

```json
"databases": {
  "Local": "psql -h localhost -p 5432 -U me",
  "Shop": "podman exec -i shop-db psql -U app"
}
```

- Triskell adds the database and its options itself, and keeps the view read-only. A `postgresql://…` address is not accepted: use `-h`, `-p` and `-U`.
- The password goes in `~/.pgpass`, never in the settings.
- The command is run without a shell. For an argument with spaces, write a list: `["psql", "-h", "…"]`.
