---
title: "Test database"
description: "Follow the tables and data of a PostgreSQL database while the tests run."
---

# Test database

The **SQL** tab of the bottom panel (or **Go > Database (SQL)**) shows the tables and contents of a PostgreSQL database running in Docker, on your machine or on the remote folder's server. It refreshes every 2 seconds: you can watch the data change during a test, or at a breakpoint.

- **Container**: the one belonging to the open folder is selected by itself as soon as it starts, if it comes from its `docker compose` or if its name contains the folder's (`postgres_blog`, `blog-db-1`). Others are chosen from the list, as when there is a doubt. Triskell uses the container's `psql` and its `POSTGRES_USER` and `POSTGRES_PASSWORD` variables: no port or password to give.
- **Contents**: 200 rows per page, sorted by clicking a header, full value (formatted JSON) by clicking a cell.
- **Filters**: right-click a cell, then **Only this value** or **Everything but this value**. Filters add up; clicking one of them, above the rows, removes it.
- **Structure**: column types, default values, keys, constraints, indexes and comments of the table.
- **Linked row**: on a foreign key, the arrow shown on hover, or a right-click, opens the row it points to in the other table. The arrow at the top left goes back to the previous one.
- **Read-only**: to change the database, the terminal button opens `psql`.
- **Transactions**: what a test writes in a transaction is only visible after its `COMMIT`. The view reports transactions in progress, and locked tables.
- If refreshing disturbs a test that is sensitive to locks, untick **Follow** or switch tabs.

## See what a test changes

Added rows and changed cells are highlighted; the old value is shown on hover. The list of tables tells how many rows each one gained or lost.

The starting point is the first time the table is read, then the start of each test if the **SQL** tab is shown. The pin button sets a new one.

- Without a primary key, a changed row counts as one deleted and one added.
- In a table of more than 200 rows, only the changed cells of the page shown are reported.
- Beyond 10,000 rows, a table is no longer counted.

## Write a query

- The input accepts several lines and suggests tables, their columns and keywords. **Ctrl+Enter** runs the query: one at a time, 1,000 rows and 10 seconds at most.
- **Up arrow** on the first line brings back the previous query, **Down arrow** on the last one returns to the next. The clock button shows them all: the last 100 of each folder are kept.
- In a `.sql` file, **Run**, above each query, or **Ctrl+Enter** runs the one under the cursor, or the selected text, on the database chosen in the **SQL** tab. It stays read-only: an `insert` is refused.

## Copy or export

The button to the right of the rows copies the result as CSV or JSON, or opens it in the editor so that you can save it. All rows are taken, not only the page shown, up to 100,000. In CSV, `NULL` gives an empty cell and an empty text gives `""`.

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
