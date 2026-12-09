routerAdd("GET", "/api/pb-query-test/collections", (e) => {
  const names = e.app
    .findAllCollections()
    .map((collection) => collection.name)
    .filter((name) => !name.startsWith("_"));
  return e.json(200, { names: names.sort() });
});
