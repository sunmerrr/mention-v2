import type { CombinedQueries } from '@app/shared/monitoring/application/combined';
import {
  PokergosuPostNotFound,
  type PokergosuQueries,
} from '@app/shared/monitoring/application/pokergosu';
import type { MonitoringQueries } from '@app/shared/monitoring/application/queries';
import type { TopicBriefingQueries } from '@app/shared/monitoring/application/topic-briefing';
import type { WorkspaceQueries } from '@app/shared/monitoring/application/workspace';
import { listSchema } from '@app/shared/monitoring/contracts/api';
import { pokergosuListSchema } from '@app/shared/monitoring/contracts/pokergosu';
import { dehydrate, HydrationBoundary, QueryClientProvider } from '@tanstack/react-query';
import { renderToReadableStream } from 'react-dom/server.browser';
import { StaticRouter } from 'react-router-dom';
import { App, preloadRoute } from './App';
import { combinedQuery, combinedScope, isCombinedPath } from './combined-query';
import {
  pokergosuDetailQuery,
  pokergosuFilters,
  pokergosuQuery,
  pokergosuSummaryQuery,
} from './pokergosu-query';
import {
  classificationQuery,
  conversationsQuery,
  detailQuery,
  overviewQuery,
  scopeFrom,
} from './queries';
import { createQueryClient } from './query-client';
import { RuntimeContext } from './runtime';
import { topicQuery, topicScope } from './topic-query';
import { routeFeature, workspaceQuery } from './workspace-query';
export async function render(
  url: string,
  queries: MonitoringQueries,
  writesEnabled: boolean,
  workspace?: WorkspaceQueries,
  local = false,
  pokergosu?: PokergosuQueries,
  combined?: CombinedQueries,
  topics?: TopicBriefingQueries,
) {
  const requestUrl = new URL(url, 'http://localhost'),
    scope = scopeFrom(requestUrl.search),
    label = requestUrl.searchParams.get('label') || '',
    client = createQueryClient(true);
  await preloadRoute(requestUrl.pathname);
  const conversationLabel = label === 'unreviewed' ? '' : label;
  const conversationStatus =
    requestUrl.searchParams.get('status') || (label === 'unreviewed' ? 'pending' : '');
  const detail = /^\/conversations\/([^/]+)$/.exec(requestUrl.pathname);
  const feature = routeFeature(requestUrl.pathname);
  const pokergosuId = /^\/(?:pokergosu|posts)\/([1-9][0-9]{0,18})$/.exec(requestUrl.pathname)?.[1];
  if (isCombinedPath(requestUrl.pathname) && combined) {
    const requested = combinedScope(requestUrl.pathname, requestUrl.search);
    await client.fetchQuery({
      ...combinedQuery(requested),
      queryFn: () => combined.read(requested),
    });
  } else if (requestUrl.pathname === '/trending' && topics) {
    const requested = topicScope(requestUrl.search);
    await client.fetchQuery({
      ...topicQuery(requested),
      queryFn: () => topics.read(requested),
    });
  } else if (pokergosuId && pokergosu) {
    await client.fetchQuery({
      ...pokergosuDetailQuery(pokergosuId),
      queryFn: async () => {
        const result = await pokergosu.detail(pokergosuId);
        if (!result) throw new PokergosuPostNotFound('Post not found');
        return result;
      },
    });
  } else if (requestUrl.pathname === '/pokergosu' && pokergosu) {
    await client.fetchQuery({
      ...pokergosuSummaryQuery(),
      queryFn: () => pokergosu.summary(),
    });
  } else if (requestUrl.pathname === '/posts' && pokergosu) {
    await client.fetchInfiniteQuery({
      ...pokergosuQuery(requestUrl.search),
      queryFn: () => pokergosu.list(pokergosuListSchema.parse(pokergosuFilters(requestUrl.search))),
    });
  } else if (feature && workspace) {
    await client.fetchQuery({
      ...workspaceQuery(feature, requestUrl.search),
      queryFn: () => workspace.read(feature, requestUrl.search, local),
    });
  } else if (detail)
    await client.fetchQuery({
      ...detailQuery(
        detail[1] ?? '',
        undefined,
        requestUrl.searchParams.get('q')?.slice(0, 100) || '',
      ),
      queryFn: () =>
        queries.detail(detail[1] ?? '', requestUrl.searchParams.get('q')?.slice(0, 100)),
    });
  else if (['/conversations', '/reviews'].includes(requestUrl.pathname)) {
    const listInput = listSchema.parse({
      ...scope,
      mention: requestUrl.searchParams.get('mention') || undefined,
      q: requestUrl.searchParams.get('q') || undefined,
      label: requestUrl.pathname === '/conversations' ? conversationLabel : label,
      status: requestUrl.pathname === '/conversations' ? conversationStatus : '',
    });
    await Promise.all([
      client.fetchQuery({
        ...overviewQuery(scope),
        queryFn: () => queries.overview(scope),
      }),
      requestUrl.pathname === '/reviews'
        ? client.fetchInfiniteQuery({
            ...classificationQuery(scope, label),
            queryFn: () => queries.classifications(listInput),
          })
        : client.fetchInfiniteQuery({
            ...conversationsQuery(
              scope,
              conversationLabel,
              conversationStatus,
              listInput.mention,
              undefined,
              listInput.q,
            ),
            queryFn: () => queries.conversations(listInput),
          }),
    ]);
  }
  if (workspace) {
    const extra: { feature: 'bookmarks' | 'delivery'; search: string }[] = [];
    if (requestUrl.pathname === '/briefing') extra.push({ feature: 'delivery', search: '' });
    const sourceId =
      detail?.[1] || (feature === 'episode' ? requestUrl.searchParams.get('id') : null);
    if (sourceId)
      extra.push({
        feature: 'bookmarks',
        search: `?kind=${detail ? 'conversation' : 'episode'}&source_id=${sourceId}`,
      });
    await Promise.all(
      extra.map(({ feature, search }) =>
        client.fetchQuery({
          ...workspaceQuery(feature, search),
          queryFn: () => workspace.read(feature, search, local),
        }),
      ),
    );
  }
  const state = dehydrate(client);
  const tree = (
    <RuntimeContext.Provider value={{ writesEnabled, local }}>
      <QueryClientProvider client={client}>
        <HydrationBoundary state={state}>
          <StaticRouter location={url}>
            <App />
          </StaticRouter>
        </HydrationBoundary>
      </QueryClientProvider>
    </RuntimeContext.Provider>
  );
  // React 18's Node byte-packing path can insert NUL padding between Korean
  // characters. Its Web Streams renderer encodes strings before packing bytes.
  let renderError: unknown;
  const stream = await renderToReadableStream(tree, {
    signal: AbortSignal.timeout(10000),
    onError(error) {
      renderError = error;
    },
  });
  await stream.allReady;
  if (renderError) {
    await stream.cancel();
    throw renderError;
  }
  const html = await new Response(stream).text();
  client.clear();
  return {
    html,
    state: { queryState: state, writesEnabled, local },
    queryBytes: Buffer.byteLength(JSON.stringify(state)),
  };
}
