/** Who links to a wiki page, and who names it without a link (#356). */
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { createWikiLinkResolver, findWikilinks, sentenceAround } from 'looprag-core/pipeline';

import { getPrincipal, requireScopeOnPrincipal } from '../middleware/auth.js';
import type { DocumentsRepository } from '../store/documents-store.js';
import type { PageText, WikiTextsReader } from '../store/wiki-pages.js';

/** The pages whose text is read. `total` counts the others too. */
const MAX_PAGES = 200;
const MAX_MENTIONS = 50;
/** A shorter name is a part of too many words. */
const SHORTEST_MENTION = 3;

const holder = z.object({
  id: z.string(),
  name: z.string(),
  sentences: z.array(z.string()).openapi({ description: 'The sentence around each place, as the page writes it.' }),
});
const json = <T extends z.ZodType>(description: string, schema: T) => ({ description, content: { 'application/json': { schema } } });

const route = createRoute({
  method: 'get', path: '/v1/wiki/pages/{id}/backlinks', security: [{ bearerAuth: [] }], tags: ['wiki'],
  request: { params: z.object({ id: z.string() }) },
  responses: {
    200: json(
      `The pages of the collection that link to this one, by name: the first ${String(MAX_PAGES)}, and \`total\` counts them all. \`mentions\` has up to ${String(MAX_MENTIONS)} pages that have its name in the text without a link.`,
      z.object({ items: z.array(holder), total: z.number().int(), mentions: z.array(holder) }),
    ),
    404: json('The page does not exist', z.object({ error: z.string() })),
  },
});

const titleOf = (name: string): string => name.slice(name.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** The places of a text that have the title as words of their own, outside a link. */
function mentionsOf(title: string, text: string): string[] {
  const links = findWikilinks(text);
  const words = title.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return [...text.matchAll(new RegExp(String.raw`(?<![\p{L}\p{N}])${words}(?![\p{L}\p{N}])`, 'giu'))]
    .filter(({ index, 0: found }) => !links.some((link) => index < link.end && index + found.length > link.start))
    .map(({ index, 0: found }) => sentenceAround(text, index, index + found.length));
}

export function registerWikiBacklinksRoute(
  app: OpenAPIHono,
  { repository, pages }: { readonly repository: Pick<DocumentsRepository, 'get'>; readonly pages: WikiTextsReader | undefined },
): void {
  app.openAPIRegistry.registerPath(route);
  if (pages === undefined) return;

  app.get('/v1/wiki/pages/:id/backlinks', requireScopeOnPrincipal('rag:read'), async (c) => {
    const { workspaceId } = getPrincipal(c);
    const page = await repository.get(workspaceId, c.req.param('id'));
    if (page?.source_type !== 'wiki') return c.json({ error: 'wiki_page_not_found' }, 404);

    const all = await pages.list(workspaceId, page.collection_id);
    const leadsTo = createWikiLinkResolver(all);
    const linking = all.filter((other) => other.id !== page.id && other.links.some((link) => leadsTo(link, other.name) === page.id));
    const title = titleOf(page.name);
    const [texts, naming] = await Promise.all([
      pages.texts(workspaceId, linking.slice(0, MAX_PAGES).map((other) => other.id)),
      title.length < SHORTEST_MENTION
        ? []
        : pages.textsWith(workspaceId, page.collection_id, title, { without: [page.id, ...linking.map((other) => other.id)], limit: MAX_MENTIONS }),
    ]);
    const withSentences = (sentencesOf: (other: PageText) => string[]) => (other: PageText) => ({
      id: other.id, name: other.name, sentences: [...new Set(sentencesOf(other))],
    });
    return c.json({
      items: texts.map(withSentences(({ name, text }) =>
        findWikilinks(text)
          .filter((link) => leadsTo(link, name) === page.id)
          .map((link) => sentenceAround(text, link.start, link.end)))),
      total: linking.length,
      mentions: naming.map(withSentences(({ text }) => mentionsOf(title, text))).filter((other) => other.sentences.length > 0),
    });
  });
}
