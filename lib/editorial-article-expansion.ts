// After the editorial repair, articles that are still under the 300-word minimum get up to two
// targeted expansion passes, so one short article doesn't fail the whole campaign. Anything still
// short afterwards is handed back unchanged, and the editorial gate refuses it as before.
export const ARTICLE_EXPANSION_ROUNDS = 2;

type Issue = { assetId: string; code: string };

export async function expandShortArticles<A extends { id: string }>(
  assets: A[],
  inspect: (assets: A[]) => Issue[],
  expand: (short: A[]) => Promise<A[]>,
  rounds = ARTICLE_EXPANSION_ROUNDS
): Promise<A[]> {
  let current = assets;
  for (let round = 0; round < rounds; round++) {
    const shortIds = new Set(inspect(current).filter((issue) => issue.code === "article-depth").map((issue) => issue.assetId));
    if (!shortIds.size) break;
    const expanded = await expand(current.filter((asset) => shortIds.has(asset.id)));
    const byId = new Map(expanded.filter((asset) => shortIds.has(asset.id)).map((asset) => [asset.id, asset]));
    current = current.map((asset) => byId.get(asset.id) ?? asset);
  }
  return current;
}
