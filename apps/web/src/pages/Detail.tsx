import type { Classification, Message } from '@app/shared/monitoring/contracts/api';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ChevronUp, MessagesSquare } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ClassificationControl } from '../components/ClassificationControl';
import {
  EvaluationStatus,
  Failure,
  OpinionNote,
  OriginBadge,
  Pending,
  time,
} from '../components/ui';
import {
  Badge,
  Box,
  Button,
  Card,
  DetailLayout,
  Disclosure,
  Flex,
  Heading,
  PageHeader,
  Section,
  Text,
} from '../design-system';
import { relatedHref, useMenuOrigin } from '../navigation';
import { api, detailQuery } from '../queries';
import {
  BookmarkSource,
  ContextExpandButton,
  Relevance,
  UndoReview,
  useContextExpansion,
} from './manage/ConversationTools';
import { Highlight } from './manage/Records';

const dayFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long',
});
const timeFormat = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  hour: 'numeric',
  minute: '2-digit',
});
const chatDay = (at: number) => dayFormat.format(at);
const chatDate = chatDay;
const chatTime = (at: number) => timeFormat.format(at);
/** KakaoTalk folds one person's messages sent in the same minute under one name and one time. */
function sameBurst(a: Message, b: Message) {
  return (
    a.author === b.author &&
    a.own === b.own &&
    !a.background &&
    !b.background &&
    chatTime(a.time) === chatTime(b.time)
  );
}

export default function Detail() {
  const menu = useMenuOrigin();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [visible, setVisible] = useState<{ id: string; before: number; after: number }>();
  const contextWindow =
    visible?.id === id ? { before: visible.before, after: visible.after } : undefined;
  const [params] = useSearchParams();
  const q = params.get('q')?.trim().slice(0, 100) || '';
  const query = useQuery(detailQuery(id, contextWindow, q));
  const classifications = useQuery({
    queryKey: ['classifications', 'conversation', id],
    queryFn: () =>
      api<Classification[]>(`/api/conversations/${encodeURIComponent(id)}/classifications`),
  });
  const expansion = useContextExpansion(id, true);
  const [undoIds, setUndoIds] = useState<unknown[]>([]);
  if (query.isPending) return <Pending />;
  if (query.isError) return <Failure error={query.error} retry={query.refetch} />;
  const { conversation: c, messages, limited, before, after } = query.data;
  const hits = messages.filter((m) => q && m.text?.toLowerCase().includes(q.toLowerCase()));
  const { contextPaging } = query.data;
  const moreContext = (direction: 'before' | 'after') => {
    if (!contextPaging) return <ContextExpandButton controller={expansion} direction={direction} />;
    const prior = direction === 'before';
    if (prior ? contextPaging.beforeTotal <= before : contextPaging.afterTotal <= after)
      return null;
    return (
      <Box className="context-expand">
        <Button
          intent="quiet"
          disabled={query.isPlaceholderData}
          loading={query.isPlaceholderData && contextWindow?.[direction] === 30}
          onClick={() =>
            setVisible({
              id,
              before: contextWindow?.before ?? 15,
              after: contextWindow?.after ?? 15,
              [direction]: 30,
            })
          }
        >
          {prior ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          {prior ? '이전' : '이후'} 대화 더 불러오기
        </Button>
      </Box>
    );
  };
  return (
    <>
      <PageHeader
        title="대화 맥락"
        description={`${c.room} · ${time(c.at)}`}
        actions={
          <Flex gap="3" align="center">
            <Button intent="quiet" asChild>
              <a href="#conversation-reactions">반응·분류</a>
            </Button>
            <Button
              intent="secondary"
              onClick={() => (window.history.state?.idx > 0 ? navigate(-1) : navigate(menu))}
            >
              <ArrowLeft size={14} />
              목록으로
            </Button>
          </Flex>
        }
      />
      {classifications.isError && (
        <Failure error={classifications.error} retry={classifications.refetch} />
      )}
      <UndoReview ids={undoIds} onDone={() => setUndoIds([])} />
      <DetailLayout
        stickyAside
        content={
          <Card className="section-card">
            <Flex align="center" gap="2" mb="4">
              <MessagesSquare size={16} />
              <Heading as="h2" size="4">
                전체 대화
              </Heading>
              <Badge color="gray">{messages.length}개</Badge>
            </Flex>
            <Text as="p" size="1" color="gray" mb="3">
              이전 맥락 {before}개 · 이후 맥락 {after}개
              {query.data.promotionFollowupNeeded
                ? ' · 홍보 이후 맥락 부족: 질문·반응을 더 확인해야 합니다'
                : limited
                  ? ' · 일부 맥락 미확보'
                  : ''}
            </Text>
            {q && (
              <Text as="p" size="2" mb="3">
                ‘{q}’ 일치 발언 {hits.length}개{' '}
                {hits[0] && <a href={`#message-${hits[0].id}`}>첫 발언 보기</a>}
              </Text>
            )}
            <div className="kakao-chat">
              {moreContext('before')}
              {messages.map((m, index) => {
                const previous = messages[index - 1];
                const next = messages[index + 1];
                const newDay = !previous || chatDay(previous.time) !== chatDay(m.time);
                const boundary = !previous || previous.phase !== m.phase;
                const first = newDay || boundary || !sameBurst(previous, m);
                const last =
                  !next ||
                  chatDay(next.time) !== chatDay(m.time) ||
                  next.phase !== m.phase ||
                  !sameBurst(m, next);
                const name = m.own ? '나' : m.author || '이름 없음';
                const bubble = (
                  <div
                    className="kakao-row"
                    id={`message-${m.id}`}
                    data-own={m.own || undefined}
                    data-first={first || undefined}
                    data-anchor={m.anchor || undefined}
                  >
                    {!m.own &&
                      (first ? (
                        <span className="kakao-avatar" aria-hidden="true">
                          {name.slice(0, 1)}
                        </span>
                      ) : (
                        <span className="kakao-avatar-space" aria-hidden="true" />
                      ))}
                    <div className="kakao-body">
                      {first && !m.own && <span className="kakao-name">{name}</span>}
                      {m.promotionReference && (
                        <span className="kakao-reference">
                          광고 원문 제외 ·{' '}
                          {m.promotionReference.method === 'explicit_reply'
                            ? '광고에 직접 답장'
                            : '광고 후속 반응 후보'}
                          {' · '}
                          {m.promotionReference.targets.join(', ')}
                          {m.promotionReference.ambiguousTargets ||
                          m.promotionReference.method === 'topic_candidate'
                            ? ' · 연결 대상 확인 필요'
                            : ''}
                        </span>
                      )}
                      <div className="kakao-line">
                        <div className="kakao-bubble">
                          {(m.text || !m.photos?.length) && (
                            <p className="message-copy">
                              <Highlight
                                value={m.text || '본문이 없는 첨부 메시지'}
                                keywords={
                                  q ? [q, ...Object.keys(c.keywords)] : Object.keys(c.keywords)
                                }
                              />
                            </p>
                          )}
                          {m.photos?.map((photo) => (
                            <a href={photo.url} key={photo.url} target="_blank" rel="noreferrer">
                              <img
                                className="chat-photo"
                                src={photo.thumbnail || photo.url}
                                alt="저장된 첨부 이미지"
                                loading="lazy"
                              />
                            </a>
                          ))}
                        </div>
                        {last && (
                          <time className="kakao-time" dateTime={new Date(m.time).toISOString()}>
                            {chatTime(m.time)}
                          </time>
                        )}
                      </div>
                      {!m.anchor && (
                        <div className="kakao-review">
                          <Relevance id={id} logId={m.id} conversation onReview={setUndoIds} />
                        </div>
                      )}
                    </div>
                  </div>
                );
                return (
                  <Fragment key={m.id}>
                    {newDay && <p className="kakao-date">{chatDate(m.time)}</p>}
                    {boundary && (
                      <p className="kakao-notice">
                        {(
                          {
                            before: '이전 맥락',
                            discussion:
                              messages.some((message) => message.promotionReference) &&
                              !Object.values(c.keywords).some((count) => count > 0)
                                ? '광고 후속 반응 구간'
                                : '키워드가 나온 구간',
                            after: '이후 맥락',
                          } as Record<string, string>
                        )[m.phase] || '대화'}
                      </p>
                    )}
                    {m.background ? (
                      <details
                        className="kakao-background"
                        open={hits.some((hit) => hit.id === m.id) || undefined}
                      >
                        <summary>
                          {m.backgroundLabel || '사진·링크·홍보 추정 자료'} · {name} ·{' '}
                          {chatTime(m.time)}
                        </summary>
                        {bubble}
                      </details>
                    ) : (
                      bubble
                    )}
                  </Fragment>
                );
              })}
              {moreContext('after')}
            </div>
          </Card>
        }
        aside={
          <div id="conversation-reactions" className="conversation-reactions">
            <Section title="대상별 반응" description="대화 맥락을 기준으로 분류합니다">
              {Object.entries(c.evaluations).map(([name, e]) => {
                const classification = classifications.data?.find((item) => item.target === name);
                return (
                  <div key={name} className="classification-row">
                    <Flex direction="column" gap="2" className="classification-target">
                      <Text weight="bold" size="2">
                        {name}
                      </Text>
                      {e.stale ? (
                        <EvaluationStatus evaluation={e} />
                      ) : (
                        <OriginBadge origin={e.origin} />
                      )}
                    </Flex>
                    <div className="classification-summary">
                      <Text as="p" size="2">
                        {e.summary || '아직 분류 메모가 없습니다.'}
                      </Text>
                      <OpinionNote detail={classification ?? e} />
                    </div>
                    <div className="classification-action">
                      {classification ? (
                        <ClassificationControl item={classification} />
                      ) : (
                        <Button
                          size="2"
                          variant="outline"
                          disabled
                          loading={classifications.isPending}
                        >
                          {classifications.isError ? '분류 로드 실패' : '분류'}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </Section>
            <Disclosure title="보관·담당자·메모">
              <BookmarkSource id={id} kind="conversation" embedded />
            </Disclosure>
            <Disclosure title="포함된 언급 대화">
              <Flex direction="column" gap="3">
                {query.data.episodes?.map((e) => (
                  <Link key={e.id} to={relatedHref(`/episode?id=${e.id}`, menu)}>
                    {e.title}
                  </Link>
                ))}
              </Flex>
            </Disclosure>
          </div>
        }
      />
    </>
  );
}
