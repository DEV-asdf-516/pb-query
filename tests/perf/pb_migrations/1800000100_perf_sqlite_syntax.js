// Collections of the sx-* fixtures (collation, GLOB, FTS5 MATCH, unary plus, BETWEEN). PB_PERF_SCALE carries the scale like the base schema.
migrate((app) => {
  const scale = JSON.parse($os.getenv("PB_PERF_SCALE"));

  const handles = new Collection({
    type: "base",
    name: "pf_handles",
    fields: [{ name: "handle", type: "text", required: true }],
    indexes: ["CREATE UNIQUE INDEX idx_pf_handles_handle ON pf_handles (handle COLLATE NOCASE)"],
  });
  app.save(handles);

  const entries = new Collection({
    type: "base",
    name: "pf_entries",
    fields: [
      { name: "title", type: "text", required: true },
      { name: "kind", type: "select", values: ["a", "b", "c"], maxSelect: 1 },
      { name: "released", type: "date" },
      { name: "owner", type: "relation", collectionId: handles.id, maxSelect: 1, cascadeDelete: false },
      { name: "published", type: "bool" },
    ],
    indexes: [
      "CREATE INDEX idx_pf_entries_title ON pf_entries (title COLLATE NOCASE)",
      "CREATE INDEX idx_pf_entries_kind ON pf_entries (kind, released DESC, id DESC)",
      "CREATE INDEX idx_pf_entries_released ON pf_entries (released DESC, id DESC)",
    ],
  });
  app.save(entries);

  const parts = new Collection({
    type: "base",
    name: "pf_parts",
    fields: [
      { name: "entry", type: "relation", collectionId: entries.id, maxSelect: 1, cascadeDelete: false },
      { name: "lanes", type: "number" },
      { name: "level", type: "number" },
    ],
    indexes: ["CREATE INDEX idx_pf_parts_entry ON pf_parts (entry, lanes, level)"],
  });
  app.save(parts);

  app.db().newQuery("CREATE VIRTUAL TABLE pf_entries_fts USING fts5(title, entryId UNINDEXED, tokenize = 'trigram')").execute();

  const seed = (sql, count) =>
    app
      .db()
      .newQuery(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {:count}) ${sql}`)
      .bind({ count, handles: scale.owners })
      .execute();

  // Handle i: User<i>, user<i> or Name<i> (hooks/shared.ts handleName), so NOCASE and GLOB see case variants and digit counts.
  seed(
    `INSERT INTO pf_handles (id, handle)
     SELECT printf('h%014d', i), CASE i % 3 WHEN 0 THEN printf('User%d', i) WHEN 1 THEN printf('user%d', i) ELSE printf('Name%d', i) END FROM n`,
    scale.owners,
  );
  seed(
    `INSERT INTO pf_entries (id, title, kind, released, owner, published)
     SELECT printf('s%014d', i), printf('%s Song %d', CASE i % 4 WHEN 0 THEN 'Alpha' WHEN 1 THEN 'beta' WHEN 2 THEN 'Gamma' ELSE 'delta' END, i),
       CASE i % 3 WHEN 0 THEN 'a' WHEN 1 THEN 'b' ELSE 'c' END, printf('2026-01-%02d 00:00:00.000Z', 1 + i % 28),
       CASE WHEN i % 25 = 0 THEN '' ELSE printf('h%014d', 1 + (i % {:handles})) END, i % 5 <> 0
     FROM n`,
    scale.items,
  );
  seed(
    `INSERT INTO pf_parts (id, entry, lanes, level)
     SELECT printf('q%014d', i), printf('s%014d', 1 + ((i - 1) / 2)), CASE i % 2 WHEN 0 THEN 4 ELSE 7 END, 1 + (i * 7) % 15 FROM n`,
    scale.items * 2,
  );
  app.db().newQuery("INSERT INTO pf_entries_fts (title, entryId) SELECT title, id FROM pf_entries").execute();
});
