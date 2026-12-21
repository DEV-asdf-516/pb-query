migrate(
  (app) => {
    const stamps = [
      { name: "created", type: "autodate", onCreate: true, onUpdate: false },
      { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
    ];

    const groups = new Collection({
      type: "base",
      name: "groups",
      listRule: "",
      viewRule: "",
      fields: [{ name: "name", type: "text", required: true }, { name: "region", type: "text" }, ...stamps],
    });
    app.save(groups);

    const accounts = new Collection({
      type: "auth",
      name: "accounts",
      listRule: '@request.auth.id != ""',
      viewRule: '@request.auth.id != ""',
      createRule: "",
      updateRule: "id = @request.auth.id",
      deleteRule: "id = @request.auth.id",
      authRule: "blocked = false",
      manageRule: "@request.auth.level >= 90",
      passwordAuth: { enabled: true, identityFields: ["email"] },
      otp: { enabled: true, duration: 180, length: 8 },
      fields: [
        { name: "name", type: "text" },
        { name: "level", type: "number", onlyInt: true },
        { name: "blocked", type: "bool" },
        { name: "avatar", type: "file", maxSelect: 1, maxSize: 1048576, mimeTypes: ["image/png"], thumbs: ["100x100"] },
        { name: "group", type: "relation", collectionId: groups.id, maxSelect: 1 },
        { name: "private_note", type: "text", hidden: true },
        ...stamps,
      ],
    });
    app.save(accounts);

    const guardedAccounts = new Collection({
      type: "auth",
      name: "guarded_accounts",
      listRule: "id = @request.auth.id",
      viewRule: "id = @request.auth.id",
      authRule: "",
      passwordAuth: { enabled: true, identityFields: ["email"] },
      otp: { enabled: true, duration: 180, length: 8 },
      mfa: { enabled: true, duration: 1800, rule: "level > 0" },
      fields: [{ name: "level", type: "number", onlyInt: true }, ...stamps],
    });
    app.save(guardedAccounts);

    const labels = new Collection({
      type: "base",
      name: "labels",
      listRule: "",
      viewRule: "",
      fields: [{ name: "title", type: "text", required: true }, { name: "weight", type: "number" }, ...stamps],
    });
    app.save(labels);

    const items = new Collection({
      type: "base",
      name: "items",
      listRule: "active = true || owner = @request.auth.id",
      viewRule: "active = true || owner = @request.auth.id",
      createRule: '@request.auth.id != ""',
      updateRule: "owner = @request.auth.id",
      deleteRule: "owner = @request.auth.id",
      fields: [
        { name: "title", type: "text", required: true, min: 1, max: 200 },
        { name: "slug", type: "text", pattern: "^[a-z0-9-]*$", autogeneratePattern: "[a-z0-9]{12}" },
        { name: "body", type: "editor", maxSize: 100000, convertURLs: false },
        { name: "contact", type: "email", exceptDomains: ["blocked.test"] },
        { name: "link", type: "url", onlyDomains: ["example.com"] },
        { name: "score", type: "number" },
        { name: "rank", type: "number", onlyInt: true, min: 0, max: 100 },
        { name: "active", type: "bool" },
        { name: "starts", type: "date" },
        { name: "category", type: "select", values: ["news", "guide", "event"], maxSelect: 1 },
        { name: "state", type: "select", values: ["draft", "review", "live"], maxSelect: 1, required: true },
        { name: "marks", type: "select", values: ["a", "b", "c", "d"], maxSelect: 4 },
        { name: "owner", type: "relation", collectionId: accounts.id, maxSelect: 1 },
        { name: "group", type: "relation", collectionId: groups.id, maxSelect: 1 },
        { name: "watchers", type: "relation", collectionId: accounts.id, maxSelect: 10 },
        { name: "labels", type: "relation", collectionId: labels.id, maxSelect: 10 },
        {
          name: "cover",
          type: "file",
          maxSelect: 1,
          maxSize: 1048576,
          thumbs: ["40x20", "40x20t", "40x20b", "40x20f", "0x20", "40x0"],
        },
        { name: "documents", type: "file", maxSelect: 5, maxSize: 1048576 },
        { name: "contract", type: "file", maxSelect: 1, maxSize: 1048576, protected: true },
        { name: "meta", type: "json", maxSize: 100000 },
        { name: "place", type: "geoPoint" },
        { name: "internal", type: "text", hidden: true },
        ...stamps,
      ],
    });
    app.save(items);
    // A relation to its own collection needs the saved collection's ID.
    items.fields.add(new RelationField({ name: "parent", collectionId: items.id, maxSelect: 1 }));
    app.save(items);

    const strictItems = new Collection({
      type: "base",
      name: "strict_items",
      listRule: "",
      viewRule: "",
      createRule: "",
      updateRule: "",
      deleteRule: "",
      fields: [
        { name: "text", type: "text", required: true },
        { name: "editor", type: "editor", required: true },
        { name: "email", type: "email", required: true },
        { name: "url", type: "url", required: true },
        { name: "number", type: "number", required: true },
        { name: "bool", type: "bool", required: true },
        { name: "date", type: "date", required: true },
        { name: "select_one", type: "select", values: ["a", "b"], maxSelect: 1, required: true },
        { name: "select_many", type: "select", values: ["a", "b", "c"], maxSelect: 3, required: true },
        { name: "relation_one", type: "relation", collectionId: labels.id, maxSelect: 1, required: true },
        { name: "relation_many", type: "relation", collectionId: labels.id, minSelect: 1, maxSelect: 3, required: true },
        { name: "file_one", type: "file", maxSelect: 1, maxSize: 1048576, required: true },
        { name: "file_many", type: "file", maxSelect: 3, maxSize: 1048576, required: true },
        { name: "json", type: "json", required: true },
        { name: "geo_point", type: "geoPoint", required: true },
        { name: "password", type: "password", required: true, min: 8 },
        ...stamps,
      ],
    });
    app.save(strictItems);

    const remarks = new Collection({
      type: "base",
      name: "remarks",
      listRule: "item.active = true",
      viewRule: "item.active = true",
      createRule: "author = @request.auth.id",
      updateRule: "author = @request.auth.id",
      deleteRule: "author = @request.auth.id",
      fields: [
        { name: "item", type: "relation", collectionId: items.id, maxSelect: 1, required: true, cascadeDelete: true },
        { name: "author", type: "relation", collectionId: accounts.id, maxSelect: 1 },
        { name: "message", type: "text", required: true },
        ...stamps,
      ],
    });
    app.save(remarks);

    const profiles = new Collection({
      type: "base",
      name: "profiles",
      listRule: "",
      viewRule: "",
      fields: [
        { name: "account", type: "relation", collectionId: accounts.id, maxSelect: 1, required: true, cascadeDelete: true },
        { name: "motto", type: "text" },
        ...stamps,
      ],
      indexes: ["CREATE UNIQUE INDEX idx_profiles_account ON profiles (account)"],
    });
    app.save(profiles);

    const vault = new Collection({
      type: "base",
      name: "vault",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [{ name: "secret", type: "text" }, { name: "owner", type: "relation", collectionId: accounts.id, maxSelect: 1 }, ...stamps],
    });
    app.save(vault);

    const itemStats = new Collection({
      type: "view",
      name: "item_stats",
      listRule: "",
      viewRule: '@request.auth.id != ""',
      viewQuery:
        "SELECT items.id, items.title, items.cover, items.owner, COUNT(remarks.id) AS remark_count " +
        "FROM items LEFT JOIN remarks ON remarks.item = items.id GROUP BY items.id",
    });
    app.save(itemStats);

    const settings = app.settings();
    settings.batch.enabled = true;
    app.save(settings);
  },
  (app) => {
    for (const name of ["item_stats", "vault", "profiles", "remarks", "strict_items", "items", "labels", "guarded_accounts", "accounts", "groups"]) {
      app.delete(app.findCollectionByNameOrId(name));
    }
  },
);
