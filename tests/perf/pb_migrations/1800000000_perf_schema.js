// Independent virtual schema for the perf harness. PB_PERF_SCALE carries the data scale chosen by the runner as JSON.
migrate((app) => {
  const raw = $os.getenv("PB_PERF_SCALE");
  if (raw === "") throw new Error("PB_PERF_SCALE is not set; start the perf server through the harness");
  const scale = JSON.parse(raw);

  const settings = app.settings();
  settings.logs.maxDays = 0;
  app.save(settings);

  const owners = new Collection({
    type: "base",
    name: "pf_owners",
    fields: [
      { name: "name", type: "text", required: true },
      { name: "tier", type: "number" },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
  });
  app.save(owners);

  const items = new Collection({
    type: "base",
    name: "pf_items",
    fields: [
      { name: "code", type: "text", required: true },
      { name: "title", type: "text", required: true },
      { name: "body", type: "editor" },
      { name: "score", type: "number" },
      { name: "rank", type: "number", onlyInt: true },
      { name: "active", type: "bool" },
      { name: "status", type: "select", values: ["draft", "live", "archived"], maxSelect: 1 },
      { name: "tags", type: "select", values: ["a", "b", "c"], maxSelect: 3 },
      { name: "owner", type: "relation", collectionId: owners.id, maxSelect: 1, cascadeDelete: false },
      { name: "payload", type: "json", maxSize: 0 },
      { name: "link", type: "url" },
      { name: "contact", type: "email" },
      { name: "starts", type: "date" },
      { name: "note", type: "text" },
      { name: "views", type: "number" },
      { name: "weight", type: "number" },
      { name: "flag", type: "bool" },
      { name: "category", type: "text" },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: [
      "CREATE UNIQUE INDEX idx_pf_items_code ON pf_items (code)",
      "CREATE INDEX idx_pf_items_owner ON pf_items (owner)",
      "CREATE INDEX idx_pf_items_score_id ON pf_items (score DESC, id)",
      "CREATE INDEX idx_pf_items_payload_score ON pf_items (score) WHERE payload IS NOT NULL",
    ],
  });
  app.save(items);

  const events = new Collection({
    type: "base",
    name: "pf_events",
    fields: [
      { name: "item", type: "relation", collectionId: items.id, maxSelect: 1, cascadeDelete: false },
      { name: "kind", type: "select", values: ["view", "like", "share"], maxSelect: 1 },
      { name: "amount", type: "number" },
      { name: "data", type: "json", maxSize: 0 },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE INDEX idx_pf_events_item_kind ON pf_events (item, kind)"],
  });
  app.save(events);

  const tokens = new Collection({
    type: "base",
    name: "pf_tokens",
    fields: [
      { name: "token", type: "text", required: true },
      { name: "owner", type: "relation", collectionId: owners.id, maxSelect: 1, cascadeDelete: false },
      { name: "used", type: "bool" },
      { name: "claimed_by", type: "text" },
      { name: "expires", type: "date" },
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_pf_tokens_token ON pf_tokens (token)"],
  });
  app.save(tokens);

  const seed = (sql, count) =>
    app
      .db()
      .newQuery(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < {:count}) ${sql}`)
      .bind({ count, owners: scale.owners, items: scale.items, perItem: scale.eventsPerItem, t: "2026-01-01 00:00:00.000Z" })
      .execute();

  seed(
    "INSERT INTO pf_owners (id, name, tier, created, updated) SELECT printf('o%014d', i), printf('Owner %d', i), i % 5, {:t}, {:t} FROM n",
    scale.owners,
  );
  seed(
    `INSERT INTO pf_items (id, code, title, body, score, rank, active, status, tags, owner, payload, link, contact, starts, note, views, weight, flag, category, created, updated)
     SELECT printf('i%014d', i), printf('C%07d', i), printf('Item %d', i), printf('Body of item %d', i), ((i * 37) % 1000) / 10.0, i % 50,
       i % 3 <> 0, CASE i % 3 WHEN 0 THEN 'draft' WHEN 1 THEN 'live' ELSE 'archived' END,
       CASE i % 2 WHEN 0 THEN '["a"]' ELSE '["b","c"]' END,
       CASE WHEN i % 25 = 0 THEN '' ELSE printf('o%014d', 1 + (i % {:owners})) END,
       CASE WHEN i % 10 = 0 THEN json_object('n', i, 'label', printf('p%d', i)) ELSE NULL END,
       printf('https://example.test/%d', i), printf('item%d@example.test', i), {:t}, '', i % 100, i * 0.5, i % 2 = 0,
       printf('cat%d', i % 20), {:t}, {:t}
     FROM n`,
    scale.items,
  );
  seed(
    `INSERT INTO pf_events (id, item, kind, amount, data, created, updated)
     SELECT printf('e%014d', i), printf('i%014d', 1 + ((i - 1) / {:perItem})), CASE i % 3 WHEN 0 THEN 'view' WHEN 1 THEN 'like' ELSE 'share' END,
       i % 7, NULL, {:t}, {:t}
     FROM n`,
    scale.items * scale.eventsPerItem,
  );
  seed(
    `INSERT INTO pf_tokens (id, token, owner, used, claimed_by, expires, created, updated)
     SELECT printf('t%014d', i), printf('tok%014d', i), printf('o%014d', 1 + (i % {:owners})), FALSE, '', '2099-01-01 00:00:00.000Z', {:t}, {:t}
     FROM n`,
    scale.tokens,
  );
});
