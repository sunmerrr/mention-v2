import { sharedPolicy } from '@app/shared/monitoring/contracts/keyword-policy';
import type {
  PokergosuComment,
  PokergosuImage,
  PokergosuPost,
  PokergosuSummary,
} from '@app/shared/monitoring/contracts/pokergosu';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUpRight,
  CheckCheck,
  Clock3,
  FileText,
  ImageIcon,
  MessageSquareText,
  RefreshCw,
} from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ClassificationControl } from '../components/ClassificationControl';
import { Empty, Failure, OpinionNote, Pending, Sentiment, time } from '../components/ui';
import {
  Badge,
  Box,
  Button,
  Callout,
  Field,
  Flex,
  Grid,
  MetricCard,
  PageHeader,
  ReadingTable,
  Section,
  Select,
  Table,
  Text,
  TextField,
} from '../design-system';
import {
  pokergosuDetailQuery,
  pokergosuFilters,
  pokergosuQuery,
  pokergosuSummaryQuery,
} from '../pokergosu-query';
import { api } from '../queries';
import { workspaceQuery } from '../workspace-query';

/** A board image: shown inline once kept, otherwise a placeholder the reader can load. */
function CapturedImage({ image, postId }: { image: PokergosuImage; postId: string }) {
  const client = useQueryClient();
  const load = useMutation({
    mutationFn: () => api<PokergosuImage>(`/api/pokergosu/${postId}/media/${image.key}`, {}),
    onSuccess: () => client.invalidateQueries({ queryKey: ['pokergosu-post', postId] }),
  });
  useEffect(() => {
    if (load.data?.state !== 'not_cached' || ['cached', 'failed'].includes(image.state)) return;
    const poll = setInterval(() => {
      void client.invalidateQueries({ queryKey: ['pokergosu-post', postId] });
    }, 2000);
    const end = setTimeout(() => clearInterval(poll), 60000);
    return () => {
      clearInterval(poll);
      clearTimeout(end);
    };
  }, [load.data?.state, image.state, client, postId]);
  const asset = ['cached', 'failed'].includes(image.state) ? image : load.data || image;
  if (asset.state === 'cached')
    return (
      <a
        className="board-image"
        href={`/api/v1/monitoring/pokergosu/media/${asset.key}`}
        target="_blank"
        rel="noopener noreferrer"
      >
        <img
          src={`/api/v1/monitoring/pokergosu/media/${asset.key}`}
          alt={asset.alt || '수집된 원문 이미지'}
          loading="lazy"
          decoding="async"
        />
      </a>
    );
  const note =
    load.data?.message ||
    (asset.state === 'unsupported'
      ? '외부 이미지라 원문에서만 볼 수 있습니다.'
      : asset.state === 'failed'
        ? asset.message || '이미지를 받지 못했습니다.'
        : '');
  return (
    <div className="board-image-slot">
      <ImageIcon size={16} aria-hidden="true" />
      <span>
        이미지{asset.width ? ` ${asset.width}×${asset.height}` : ''}
        {note && ` · ${note}`}
      </span>
      {asset.state === 'not_cached' && (
        <Button intent="quiet" loading={load.isPending} onClick={() => load.mutate()}>
          {load.data?.state === 'not_cached' ? '보관 확인' : '불러오기'}
        </Button>
      )}
      {load.isError && <Failure error={load.error} />}
    </div>
  );
}
function ImageGallery({
  images = [],
  skipped = 0,
  postId,
}: {
  images: PokergosuImage[];
  skipped: number;
  postId: string;
}) {
  if (!images.length && !skipped) return null;
  return (
    <div className="board-images">
      {images.map((image) => (
        <CapturedImage key={image.key} image={image} postId={postId} />
      ))}
      {!!skipped && (
        <Text as="p" size="1" color="gray">
          이미지 {skipped}개는 주소를 읽지 못해 저장하지 못했습니다.
        </Text>
      )}
    </div>
  );
}
function Keywords({ values }: { values: string[] }) {
  return (
    <Flex gap="1" wrap="wrap">
      {values.length ? (
        values.map((k) => (
          <Badge key={k} color="iris">
            {k}
          </Badge>
        ))
      ) : (
        <Text size="1" color="gray">
          일치 키워드 없음
        </Text>
      )}
    </Flex>
  );
}
function Status({ summary: s }: { summary: PokergosuSummary }) {
  const status = s.monitor?.status;
  return (
    <>
      <Text as="p" size="1" color="gray" mb="3">
        전체 수집 현황 · 아래 검색 조건과 별개입니다.
      </Text>
      <Grid columns={{ initial: '2', lg: '4' }} gap="4" className="metric-grid">
        <MetricCard
          label="수집한 글"
          icon={<FileText size={16} />}
          value={s.collected}
          unit="개"
          description="본문까지 저장된 전체 글"
        />
        <MetricCard
          label="관심 글"
          icon={<CheckCheck size={16} />}
          value={s.matched}
          unit="개"
          description="본문 또는 댓글에 포함 키워드 일치"
        />
        <MetricCard
          label="저장한 댓글"
          icon={<MessageSquareText size={16} />}
          value={s.comments}
          unit="개"
          description="텍스트·미디어 댓글 포함"
        />
        <MetricCard
          label="본문 미수집"
          icon={<Clock3 size={16} />}
          value={s.pending}
          unit="개"
          description="글 번호만 발견했고 본문은 아직 없는 글"
        />
      </Grid>
      <Flex gap="3" align="center" wrap="wrap" mb="4">
        <Badge color={status === 'running' ? 'jade' : 'gray'}>
          {status === 'running'
            ? s.monitor?.phase === 'rest'
              ? '다음 수집 대기 기록'
              : '자동 수집 실행 기록'
            : status === 'paused'
              ? '수집 일시 중지 기록'
              : status === 'stopped'
                ? '수집 중지 기록'
                : '수집 기록 없음'}
        </Badge>
        <Text size="1" color="gray">
          {s.lastCheckedAt
            ? `마지막 본문 확인 ${time(s.lastCheckedAt)} · 한국 시간`
            : '아직 본문 수집 기록이 없습니다.'}
        </Text>
        {s.monitor?.phase === 'rest' && s.monitor.nextAt && (
          <Text size="1" color="gray">
            다음 목록 확인 예약 {time(s.monitor.nextAt)}
          </Text>
        )}
      </Flex>
      {!!s.readErrors && (
        <Text as="p" size="2" color="gray" mb="4">
          본문 읽기 실패 {s.readErrors}개를 기록하고 자동 재시도 대상에서 제외했습니다.
        </Text>
      )}
      {!!s.monitor?.discoveryGaps && (
        <Callout.Root color="amber" mb="4">
          <Callout.Text>
            이전 확인 지점에 도달하지 못한 기록이 {s.monitor.discoveryGaps}회 있습니다. 저장된
            내용은 게시판 전체를 대표하지 않을 수 있습니다.
          </Callout.Text>
        </Callout.Root>
      )}
    </>
  );
}
/** A post's classifications, narrowed to the filtered target when there is one. */
function postOpinions(post: PokergosuPost, target?: string) {
  return (post.opinions ?? []).filter((opinion) => !target || opinion.target === target);
}
const stanceNames = {
  positive: '긍정',
  negative: '부정',
  neutral: '중립',
  mixed: '혼합',
  uncertain: '판단 보류',
} as const;
function PostFilters({
  search,
  groups,
  onChange,
}: {
  search: string;
  /** Keyword group names (대분류) from the shared keyword policy. */
  groups: string[];
  onChange: (params: URLSearchParams) => void;
}) {
  const filters = pokergosuFilters(search);
  const [keyword, setKeyword] = useState(filters.keyword),
    [match, setMatch] = useState(filters.match),
    [target, setTarget] = useState(filters.target ?? ''),
    [label, setLabel] = useState(filters.label ?? '');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget),
      next = new URLSearchParams();
    if (filters.mention) next.set('mention', filters.mention);
    if (target) next.set('target', target);
    if (label) next.set('label', label);
    for (const key of ['q', 'keyword', 'day', 'match', 'from', 'through']) {
      const value = String(form.get(key) || '');
      if (value && value !== 'all') next.set(key, value);
    }
    onChange(next);
  }
  return (
    <form onSubmit={submit}>
      <Grid columns={{ initial: '1', sm: '2', lg: '4' }} gap="3" mb="4">
        <Field id="pg-search" label="본문·댓글 검색">
          <TextField.Root
            id="pg-search"
            name="q"
            type="search"
            maxLength={100}
            defaultValue={filters.q}
            placeholder="검색어를 입력하세요"
          />
        </Field>
        <Field id="pg-target" label="분석 대상">
          <Select.Root
            value={target || 'all'}
            onValueChange={(value) => setTarget(value === 'all' ? '' : value)}
          >
            <Select.Trigger id="pg-target">{target || '모든 대상'}</Select.Trigger>
            <Select.Content>
              <Select.Item value="all">모든 대상</Select.Item>
              {[...new Set([...groups, ...(filters.target ? [filters.target] : [])])].map(
                (name) => (
                  <Select.Item key={name} value={name}>
                    {name}
                  </Select.Item>
                ),
              )}
            </Select.Content>
          </Select.Root>
        </Field>
        {filters.keyword && (
          <Field id="pg-keyword" label="일치한 관심 키워드">
            <Select.Root
              name="keyword"
              value={keyword || 'all'}
              onValueChange={(value) => setKeyword(value === 'all' ? '' : value)}
            >
              <Select.Trigger id="pg-keyword">{keyword || '전체 키워드'}</Select.Trigger>
              <Select.Content>
                <Select.Item value="all">전체 키워드</Select.Item>
                <Select.Item value={filters.keyword}>{filters.keyword}</Select.Item>
              </Select.Content>
            </Select.Root>
          </Field>
        )}
        <Field id="pg-match" label="글 범위">
          <Select.Root name="match" value={match} onValueChange={setMatch}>
            <Select.Trigger id="pg-match">
              {match === 'matched' ? '관심 글만' : '수집한 글 전체'}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="all">수집한 글 전체</Select.Item>
              <Select.Item value="matched">관심 글만</Select.Item>
            </Select.Content>
          </Select.Root>
        </Field>
        <Field id="pg-day" label="마지막 수집일 (한국 시간)">
          <TextField.Root id="pg-day" name="day" type="date" defaultValue={filters.day} />
        </Field>
        <Field id="pg-label" label="여론 분류">
          <Select.Root
            value={label || 'all'}
            onValueChange={(value) => setLabel(value === 'all' ? '' : value)}
          >
            <Select.Trigger id="pg-label">
              {label ? stanceNames[label as keyof typeof stanceNames] : '모든 여론'}
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="all">모든 여론</Select.Item>
              {Object.entries(stanceNames).map(([key, name]) => (
                <Select.Item key={key} value={key}>
                  {name}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Field>
        <Field id="pg-from" label="작성일 시작 (한국 시간)">
          <TextField.Root id="pg-from" name="from" type="date" defaultValue={filters.from ?? ''} />
        </Field>
        <Field id="pg-through" label="작성일 끝 (한국 시간)">
          <TextField.Root
            id="pg-through"
            name="through"
            type="date"
            defaultValue={filters.through ?? ''}
          />
        </Field>
      </Grid>
      <Flex gap="3" mb="5" align="center">
        <Button type="submit">조회</Button>
        <Button type="button" intent="quiet" onClick={() => onChange(new URLSearchParams())}>
          필터 초기화
        </Button>
      </Flex>
    </form>
  );
}
function PostList() {
  const { search } = useLocation(),
    [params, setParams] = useSearchParams();
  const query = useInfiniteQuery(pokergosuQuery(search)),
    policy = useQuery({
      ...workspaceQuery('keywords', ''),
      select: (data) => sharedPolicy(data as Record<string, unknown>),
    });
  const filters = pokergosuFilters(search),
    groups = policy.data?.keyword_groups.map((group) => group.name) ?? [];
  const first = query.data?.pages[0],
    items = query.data?.pages.flatMap((p) => p.items) || [];
  return (
    <>
      <PageHeader
        title="게시글 목록"
        description="포커고수 자유게시판에서 수집한 본문·댓글을 조회합니다."
        actions={
          <Button intent="secondary" loading={query.isFetching} onClick={() => query.refetch()}>
            <RefreshCw size={14} />
            수집 데이터 새로고침
          </Button>
        }
      />
      <Section
        title="수집한 게시글"
        description={
          first
            ? `현재 조건 ${first.total}개 · 글 번호 최신순 · 30~60분 주기 · 새벽 2~8시 수집 휴식`
            : '저장된 데이터를 조회합니다.'
        }
      >
        <PostFilters key={params.toString()} search={search} groups={groups} onChange={setParams} />
        {query.isPending ? (
          <Pending />
        ) : query.isError ? (
          <Failure error={query.error} retry={query.refetch} />
        ) : (
          <>
            {first && !first.summary.available && (
              <Callout.Root mb="4">
                <Callout.Text>포커고수 수집 데이터가 아직 연결되지 않았습니다.</Callout.Text>
              </Callout.Root>
            )}
            {!items.length ? (
              <Empty>이 조건에 맞는 수집 글이 없습니다.</Empty>
            ) : (
              <ReadingTable label="수집한 포커고수 게시글">
                <Table.Header>
                  <Table.Row>
                    <Table.ColumnHeaderCell>게시글</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>대상 / 분류</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>댓글</Table.ColumnHeaderCell>
                    <Table.ColumnHeaderCell>마지막 확인</Table.ColumnHeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {items.map((post) => (
                    <Table.Row key={post.id}>
                      <Table.Cell>
                        <Link
                          to={`/posts/${post.id}?${params.toString()}`}
                          state={{ fromList: true }}
                          className="conversation-link"
                        >
                          <Text as="p" weight="medium" size="2">
                            {post.title}
                          </Text>
                        </Link>
                        <Text as="p" size="1" color="gray" mt="1">
                          {post.author || '작성자 미확인'} ·{' '}
                          {post.publishedAt || '작성 시각 미확인'}
                        </Text>
                        <Text as="p" size="2" className="preview-copy" mt="2">
                          {post.excerpt || '글자 없이 이미지·첨부만 올린 글'}
                        </Text>
                        {postOpinions(post, filters.target).map((opinion) =>
                          opinion.summary ? (
                            <Text
                              key={opinion.target}
                              as="p"
                              size="1"
                              color="gray"
                              className="preview-copy"
                              mt="2"
                            >
                              {opinion.target} · 분류 요약: {opinion.summary}
                            </Text>
                          ) : null,
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        <Flex direction="column" align="start" gap="1">
                          {postOpinions(post, filters.target).length ? (
                            postOpinions(post, filters.target).map((opinion) => (
                              <Text key={opinion.target} size="2" weight="medium">
                                {opinion.target}{' '}
                                <Sentiment label={opinion.stale ? 'unreviewed' : opinion.label} />
                              </Text>
                            ))
                          ) : (
                            <Text size="1" color="gray">
                              관심 대상 없음
                            </Text>
                          )}
                        </Flex>
                      </Table.Cell>
                      <Table.Cell>
                        <Text as="p" size="2">
                          저장 {post.commentCount}개
                        </Text>
                        <Text size="1" color="gray">
                          키워드 일치 {post.matchedComments}개
                        </Text>
                        {!!post.imageCount && (
                          <Text as="p" size="1" color="gray">
                            사진 {post.imageCount}개
                          </Text>
                        )}
                      </Table.Cell>
                      <Table.Cell>
                        <Text size="1" color="gray">
                          {time(post.checkedAt)}
                        </Text>
                      </Table.Cell>
                    </Table.Row>
                  ))}
                </Table.Body>
              </ReadingTable>
            )}
            {query.hasNextPage && (
              <Flex justify="center" mt="4">
                <Button
                  intent="secondary"
                  loading={query.isFetchingNextPage}
                  onClick={() => query.fetchNextPage()}
                >
                  게시글 더 보기 · {items.length} / {first?.total}
                </Button>
              </Flex>
            )}
          </>
        )}
      </Section>
    </>
  );
}
/** The board marks an edited post by prefixing the author's name; show it as a label instead. */
function byline(author: string) {
  const edited = author.startsWith('(수정됨)');
  return { name: (edited ? author.slice(5) : author).trim(), edited };
}

/** Comments as a community board lists them: one row each, replies indented once under their parent. */
function CommentThread({
  comments,
  postId,
  writer,
}: {
  comments: PokergosuComment[];
  postId: string;
  /** The post's author, marked 글쓴이 where they comment. */
  writer: string;
}) {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const children = new Map<string, PokergosuComment[]>();
  const roots: PokergosuComment[] = [];
  for (const comment of comments) {
    const parent = comment.parentId ? byId.get(comment.parentId) : undefined;
    if (parent) children.set(parent.id, [...(children.get(parent.id) ?? []), comment]);
    else roots.push(comment);
  }
  // Parent links that loop never reach a root; surface those comments at the top level instead.
  const reached = new Set<string>();
  const walk = (comment: PokergosuComment) => {
    if (reached.has(comment.id)) return;
    reached.add(comment.id);
    for (const reply of children.get(comment.id) ?? []) walk(reply);
  };
  roots.forEach(walk);
  for (const comment of comments) {
    if (reached.has(comment.id)) continue;
    roots.push(comment);
    walk(comment);
  }
  // Flatten each root's replies in thread order, so every reply sits one step in, as on the board.
  const rows: { comment: PokergosuComment; depth: number }[] = [];
  const add = (comment: PokergosuComment, depth: number) => {
    rows.push({ comment, depth });
    for (const reply of children.get(comment.id) ?? []) add(reply, depth + 1);
  };
  for (const root of roots) add(root, 0);
  return (
    <ol className="board-thread">
      {rows.map(({ comment, depth }) => {
        const parent = comment.parentId ? byId.get(comment.parentId) : undefined;
        const missingParent = !!comment.parentId && !parent;
        const name = comment.author || '작성자 미확인';
        return (
          <li
            key={comment.id}
            className="board-comment"
            data-reply={depth > 0 || missingParent || undefined}
            data-keyword={comment.keywords.length > 0 || undefined}
          >
            <div className="board-comment-head">
              <b className="board-nick">{name}</b>
              {!!writer && comment.author === writer && (
                <span className="board-writer">글쓴이</span>
              )}
              <time>{comment.publishedAt || '작성 시각 미확인'}</time>
            </div>
            <p className="message-copy board-comment-text">
              {depth > 1 && parent && (
                <span className="board-mention">@{parent.author || '작성자 미확인'} </span>
              )}
              {missingParent && <span className="board-mention">(저장되지 않은 댓글에 답글) </span>}
              {comment.formattedText || comment.text || (comment.hasMedia ? '' : '내용 없음')}
            </p>
            <ImageGallery images={comment.images} skipped={comment.imagesSkipped} postId={postId} />
            {comment.hasMedia && !comment.images?.length && (
              <p className="board-image-slot">
                <ImageIcon size={16} aria-hidden="true" />
                <span>이미지·미디어 · 원문에서 확인</span>
              </p>
            )}
            {comment.keywords.length > 0 && (
              <Box mt="2">
                <Keywords values={comment.keywords} />
              </Box>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function PostDetail({ id }: { id: string }) {
  const query = useQuery(pokergosuDetailQuery(id)),
    { search, state } = useLocation(),
    navigate = useNavigate();
  const data = query.data;
  return (
    <>
      <Flex mb="4" justify="between" gap="2" wrap="wrap">
        <Button intent="quiet" asChild>
          <Link
            to={`/posts${search}`}
            onClick={(event) => {
              // Going back returns to the list where the reader left it, scroll included.
              if (state?.fromList && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                navigate(-1);
              }
            }}
          >
            <ArrowLeft size={14} />
            게시글 목록
          </Link>
        </Button>
        {data && (
          <Flex gap="2" wrap="wrap">
            {!!data.evaluations?.length && (
              <Button intent="quiet" asChild>
                <a href="#post-evaluations">대상별 분류</a>
              </Button>
            )}
            <Button intent="secondary" asChild>
              <a href={data.post.url} target="_blank" rel="noopener noreferrer">
                포커고수 원문
                <ArrowUpRight size={14} />
              </a>
            </Button>
          </Flex>
        )}
      </Flex>
      {query.isPending ? (
        <Pending />
      ) : query.isError ? (
        <Failure error={query.error} retry={query.refetch} />
      ) : (
        data && (
          <>
            <article className="board-post" aria-label="게시글 원문">
              <header className="board-head">
                <span className="board-source">포커고수 · 자유게시판</span>
                <h1 className="board-title">{data.post.title}</h1>
                <div className="board-meta">
                  <span className="board-byline">
                    <b className="board-nick">{byline(data.post.author).name || '작성자 미확인'}</b>
                    {byline(data.post.author).edited && <span>수정됨</span>}
                  </span>
                  <span className="board-stats">
                    <time>{data.post.publishedAt || '작성 시각 미확인'}</time>
                    <span>
                      댓글 <b>{data.post.commentCount}</b>
                    </span>
                  </span>
                </div>
              </header>
              <div className="board-body">
                {(data.formattedBody || data.body) && (
                  <p className="message-copy">{data.formattedBody || data.body}</p>
                )}
                <ImageGallery images={data.images} skipped={data.imagesSkipped} postId={id} />
                {!(data.formattedBody || data.body) && !data.images?.length && (
                  <Text as="p" color="gray">
                    글자 없이 첨부만 올린 글입니다.
                  </Text>
                )}
              </div>
              {data.post.keywords.length > 0 && (
                <div className="board-keywords">
                  <Text size="1" color="gray">
                    일치 키워드
                  </Text>
                  <Keywords values={data.post.keywords} />
                </div>
              )}
            </article>
            <section className="board-comments" aria-label="댓글">
              <h2 className="board-comments-head">
                댓글 <b>{data.post.commentCount}</b>
              </h2>
              {data.comments.length ? (
                <CommentThread
                  comments={data.comments}
                  postId={id}
                  writer={byline(data.post.author).name}
                />
              ) : (
                <Empty>저장된 댓글이 없습니다.</Empty>
              )}
              <p className="board-comments-foot">
                마지막 확인 {time(data.post.checkedAt)} · 키워드 일치 댓글{' '}
                {data.post.matchedComments}개 ·{' '}
                {data.coverage === 'visible-complete'
                  ? '수집 당시 표시된 댓글 전부'
                  : `댓글 일부 누락 (화면 표시 ${data.reportedComments ?? '미확인'}, 건너뜀 ${data.skippedComments}, 표시 안 됨 ${data.unavailableComments})`}
                {data.commentsLimited && ' · 처음 100개만 표시, 나머지는 원문에서 확인'}
              </p>
            </section>
            {data.evaluations && (
              <div id="post-evaluations">
                <Section
                  title="대상별 분류"
                  description="게시글과 저장된 댓글의 맥락을 함께 보고 분류합니다."
                >
                  {data.evaluations.length ? (
                    data.evaluations.map((item) => (
                      <Box key={item.id} mb="3">
                        <Flex justify="between" align="center" gap="3" wrap="wrap">
                          <Text weight="medium">{item.target}</Text>
                          <ClassificationControl
                            item={item}
                            endpoint={`/api/pokergosu/${id}/reviews`}
                          />
                        </Flex>
                        {item.summary && (
                          <Text as="p" size="2" mt="1">
                            {item.summary}
                          </Text>
                        )}
                        <OpinionNote detail={item} />
                      </Box>
                    ))
                  ) : (
                    <Text size="2" color="gray">
                      현재 포커고수 수집 키워드에 해당하는 대상이 없습니다.
                    </Text>
                  )}
                </Section>
              </div>
            )}
          </>
        )
      )}
    </>
  );
}
function OpinionOverview() {
  const query = useQuery(pokergosuSummaryQuery()),
    data = query.data;
  return (
    <>
      <PageHeader
        title="포커고수 여론"
        description="관심 키워드와 수집 현황을 살펴보고, 원문은 게시글 목록에서 확인합니다."
        actions={
          <>
            <Button intent="secondary" loading={query.isFetching} onClick={() => query.refetch()}>
              <RefreshCw size={14} />
              수집 데이터 새로고침
            </Button>
            <Button asChild>
              <Link to="/posts">게시글 목록</Link>
            </Button>
          </>
        }
      />
      {query.isPending ? (
        <Pending />
      ) : query.isError ? (
        <Failure error={query.error} retry={query.refetch} />
      ) : (
        data && (
          <>
            <Status summary={data} />
            {!data.available && (
              <Callout.Root mb="4">
                <Callout.Text>포커고수 수집 데이터가 아직 연결되지 않았습니다.</Callout.Text>
              </Callout.Root>
            )}
            <Section
              title="발견된 관심 키워드"
              description="본문·댓글에 일치한 포함 키워드입니다. 키워드를 누르면 해당 게시글을 볼 수 있습니다."
              actions={
                <Button intent="quiet" asChild>
                  <Link to="/posts?match=matched">관심 글 {data.matched}개 보기</Link>
                </Button>
              }
            >
              {data.keywords.length ? (
                <Flex gap="2" wrap="wrap">
                  {data.keywords.map((keyword) => (
                    <Button key={keyword} intent="secondary" asChild>
                      <Link to={`/posts?keyword=${encodeURIComponent(keyword)}`}>{keyword}</Link>
                    </Button>
                  ))}
                </Flex>
              ) : (
                <Empty>아직 발견된 관심 키워드가 없습니다.</Empty>
              )}
            </Section>
            <Section title="여론 분석 상태">
              <Callout.Root>
                <Callout.Text>
                  현재 관심 글 {data.matched}개는 미분류 상태입니다. 긍정·부정은 아직 분류하지
                  않았으며, 키워드 일치 자체가 여론 판단을 뜻하지는 않습니다.
                </Callout.Text>
              </Callout.Root>
            </Section>
          </>
        )
      )}
    </>
  );
}
export default function Pokergosu() {
  const { id } = useParams();
  const { pathname } = useLocation();
  return id ? (
    <PostDetail id={id} />
  ) : pathname === '/pokergosu' ? (
    <OpinionOverview />
  ) : (
    <PostList />
  );
}
