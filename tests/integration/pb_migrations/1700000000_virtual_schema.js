migrate(
  (app) => {
    const members = new Collection({
      type: "auth",
      name: "members",
      listRule: "id = @request.auth.id",
      viewRule: "id = @request.auth.id",
      fields: [
        { name: "nickname", type: "text", required: true, max: 64 },
        { name: "level", type: "number", onlyInt: true },
        { name: "avatar", type: "file", maxSelect: 1, maxSize: 1048576 },
        { name: "created", type: "autodate", onCreate: true, onUpdate: false },
        { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
      ],
    });
    app.save(members);

    const teams = new Collection({
      type: "base",
      name: "teams",
      listRule: '@request.auth.id != ""',
      viewRule: '@request.auth.id != ""',
      fields: [
        { name: "title", type: "text", required: true },
        { name: "members", type: "relation", collectionId: members.id, maxSelect: 99, cascadeDelete: false },
        { name: "created", type: "autodate", onCreate: true, onUpdate: false },
        { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
      ],
    });
    app.save(teams);

    const posts = new Collection({
      type: "base",
      name: "posts",
      listRule: "published = true || author = @request.auth.id",
      viewRule: "published = true || author = @request.auth.id",
      fields: [
        { name: "title", type: "text", required: true },
        { name: "body", type: "editor" },
        { name: "contact", type: "email" },
        { name: "link", type: "url" },
        { name: "score", type: "number" },
        { name: "published", type: "bool" },
        { name: "publish_at", type: "date" },
        { name: "status", type: "select", values: ["draft", "review", "live"], maxSelect: 1 },
        { name: "tags", type: "select", values: ["news", "guide", "release", "misc"], maxSelect: 4 },
        { name: "author", type: "relation", collectionId: members.id, maxSelect: 1, cascadeDelete: false },
        { name: "team", type: "relation", collectionId: teams.id, maxSelect: 1, cascadeDelete: false },
        { name: "editors", type: "relation", collectionId: members.id, maxSelect: 10, cascadeDelete: false },
        { name: "cover", type: "file", maxSelect: 1, maxSize: 1048576 },
        { name: "attachments", type: "file", maxSelect: 5, maxSize: 1048576 },
        { name: "meta", type: "json", maxSize: 0 },
        { name: "location", type: "geoPoint" },
        { name: "created", type: "autodate", onCreate: true, onUpdate: false },
        { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
      ],
    });
    app.save(posts);

    const comments = new Collection({
      type: "base",
      name: "comments",
      listRule: "",
      viewRule: "",
      fields: [
        { name: "post", type: "relation", collectionId: posts.id, maxSelect: 1, required: true, cascadeDelete: true },
        { name: "author", type: "relation", collectionId: members.id, maxSelect: 1, cascadeDelete: false },
        { name: "message", type: "text", required: true },
        { name: "created", type: "autodate", onCreate: true, onUpdate: false },
        { name: "updated", type: "autodate", onCreate: true, onUpdate: true },
      ],
    });
    app.save(comments);

    const postStats = new Collection({
      type: "view",
      name: "post_stats",
      listRule: "",
      viewRule: "",
      viewQuery:
        "SELECT posts.id, posts.author, COUNT(comments.id) AS comment_count " +
        "FROM posts LEFT JOIN comments ON comments.post = posts.id GROUP BY posts.id",
    });
    app.save(postStats);
  },
  (app) => {
    for (const name of ["post_stats", "comments", "posts", "teams", "members"]) {
      app.delete(app.findCollectionByNameOrId(name));
    }
  },
);
