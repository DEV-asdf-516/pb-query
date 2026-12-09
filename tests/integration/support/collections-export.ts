export async function exportCollections(url: string, superuserToken: string): Promise<Record<string, unknown>[]> {
  const response = await fetch(`${url}/api/collections?perPage=500`, { headers: { Authorization: superuserToken } });
  if (!response.ok) throw new Error(`Collections export failed: HTTP ${response.status} ${await response.text()}`);
  const { items } = (await response.json()) as { items: Record<string, unknown>[] };
  return items.map((collection) =>
    Object.fromEntries(Object.entries(collection).filter(([key]) => key !== "created" && key !== "updated")),
  );
}
