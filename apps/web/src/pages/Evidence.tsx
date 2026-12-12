import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUpRight, MessageSquareText } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Empty, Failure, Pending, time } from '../components/ui';
import { Box, Button, Card, Flex, PageHeader, Table, Tabs, Text } from '../design-system';
import { relatedHref, useMenuOrigin } from '../navigation';
import { pokergosuQuery } from '../pokergosu-query';
import { conversationsQuery } from '../queries';
import { selectedEvaluation } from './Conversations';

const stanceNames: Record<string, string> = { negative: '부정', positive: '긍정' };
const sources = ['kakao', 'pokergosu'] as const;
type Source = (typeof sources)[number];

const shortDay = (day: string) => day.slice(5).replace('-', '.');

function More({
  shown,
  total,
  loading,
  onClick,
}: {
  shown: number;
  total: number;
  loading: boolean;
  onClick: () => void;
}) {
  return (
    <Flex justify="center" mt="4">
      <Button variant="soft" color="gray" loading={loading} onClick={onClick}>
        <ArrowDown size={14} />더 보기 · {shown} / {total}
      </Button>
    </Flex>
  );
}

function Rows({ children }: { children: ReactNode }) {
  return (
    <Box className="table-scroll mention-responsive-scroll">
      <Table.Root className="mention-responsive-table">
        <Table.Header>
          <Table.Row>
            <Table.ColumnHeaderCell>분류 요약·원문</Table.ColumnHeaderCell>
            <Table.ColumnHeaderCell>출처</Table.ColumnHeaderCell>
          </Table.Row>
        </Table.Header>
        <Table.Body>{children}</Table.Body>
      </Table.Root>
    </Box>
  );
}

/**
 * The records behind one stance bar of the weekly comparison: one keyword, one stance, one week,
 * split by source so readers can check where the share came from.
 */
export default function Evidence() {
  const menu = useMenuOrigin();
  const [params, setParams] = useSearchParams();
  const target = params.get('target') || '';
  const label = params.get('label') || '';
  const from = params.get('from') || '';
  const through = params.get('through') || '';
  const filters = new URLSearchParams({ target, label, from, through }).toString();

  const kakao = useInfiniteQuery(
    conversationsQuery({ day: '', target }, label, '', '', { from, through }),
  );
  const forum = useInfiniteQuery(pokergosuQuery(`?${filters}`));
  const conversations = kakao.data?.pages.flatMap((page) => page.items) ?? [];
  const posts = forum.data?.pages.flatMap((page) => page.items) ?? [];
  const totals: Record<Source, number | undefined> = {
    kakao: kakao.data?.pages[0]?.total,
    pokergosu: forum.data?.pages[0]?.total,
  };
  const requested = params.get('source');
  const tab: Source =
    requested === 'kakao' || requested === 'pokergosu'
      ? requested
      : totals.kakao === 0 && totals.pokergosu
        ? 'pokergosu'
        : 'kakao';
  const stance = stanceNames[label] ?? '';

  function select(value: string) {
    const next = new URLSearchParams(params);
    next.set('source', value);
    setParams(next, { replace: true });
  }

  return (
    <>
      <PageHeader
        title={`${target || '전체 키워드'} ${stance} 의견`}
        description={[
          from &&
            through &&
            (from === through ? shortDay(from) : `${shortDay(from)} ~ ${shortDay(through)}`),
          `${target ? `${target}에 대해 ` : ''}${stance ? `${stance}으로 분류된 ` : ''}카톡 대화와 포커고수 게시글입니다.`,
        ]
          .filter(Boolean)
          .join(' · ')}
      />
      <Card className="section-card">
        <Tabs.Root value={tab} onValueChange={select}>
          <Tabs.List>
            {sources.map((source) => (
              <Tabs.Trigger key={source} value={source}>
                {source === 'kakao' ? '카톡' : '포커고수'}{' '}
                {totals[source] === undefined ? '' : `${totals[source]?.toLocaleString('ko-KR')}건`}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
          <Box pt="4">
            <Tabs.Content value="kakao">
              {kakao.isPending ? (
                <Pending />
              ) : kakao.isError ? (
                <Failure error={kakao.error} retry={kakao.refetch} />
              ) : !conversations.length ? (
                <Empty>이 조건에 맞는 카톡 대화가 없습니다.</Empty>
              ) : (
                <>
                  <Rows>
                    {conversations.map((item) => {
                      const evaluation = selectedEvaluation(item, target, label);
                      return (
                        <Table.Row key={item.id}>
                          <Table.Cell>
                            <Link
                              to={relatedHref(`/conversations/${item.id}?${filters}`, menu)}
                              className="conversation-link"
                            >
                              <Text as="p" className="preview-copy" size="2" weight="medium">
                                {evaluation?.[1].summary || item.title}
                              </Text>
                              <Flex gap="2" mt="2" align="center">
                                <MessageSquareText size={12} />
                                <Text size="1" color="gray">
                                  맥락 {item.messageCount}개
                                </Text>
                                <ArrowUpRight size={12} />
                              </Flex>
                            </Link>
                          </Table.Cell>
                          <Table.Cell>
                            <Text as="p" size="1" className="room-name">
                              {item.room}
                            </Text>
                            <Text size="1" color="gray">
                              {time(item.at)}
                            </Text>
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Rows>
                  {kakao.hasNextPage && (
                    <More
                      shown={conversations.length}
                      total={totals.kakao ?? 0}
                      loading={kakao.isFetchingNextPage}
                      onClick={() => kakao.fetchNextPage()}
                    />
                  )}
                </>
              )}
            </Tabs.Content>
            <Tabs.Content value="pokergosu">
              {forum.isPending ? (
                <Pending />
              ) : forum.isError ? (
                <Failure error={forum.error} retry={forum.refetch} />
              ) : !posts.length ? (
                <Empty>이 조건에 맞는 포커고수 게시글이 없습니다.</Empty>
              ) : (
                <>
                  <Rows>
                    {posts.map((post) => {
                      const opinion = post.opinions?.find((item) => item.target === target);
                      return (
                        <Table.Row key={post.id}>
                          <Table.Cell>
                            <Link
                              to={relatedHref(`/posts/${post.id}?${filters}`, menu)}
                              className="conversation-link"
                            >
                              <Text as="p" className="preview-copy" size="2" weight="medium">
                                {opinion?.summary || post.title}
                              </Text>
                              <Flex gap="2" mt="2" align="center">
                                <Text size="1" color="gray">
                                  원문: {post.title}
                                </Text>
                                <ArrowUpRight size={12} />
                              </Flex>
                            </Link>
                          </Table.Cell>
                          <Table.Cell>
                            <Text as="p" size="1">
                              {post.author || '작성자 미확인'}
                            </Text>
                            <Text size="1" color="gray">
                              {post.publishedAt || '작성 시각 미확인'}
                            </Text>
                          </Table.Cell>
                        </Table.Row>
                      );
                    })}
                  </Rows>
                  {forum.hasNextPage && (
                    <More
                      shown={posts.length}
                      total={totals.pokergosu ?? 0}
                      loading={forum.isFetchingNextPage}
                      onClick={() => forum.fetchNextPage()}
                    />
                  )}
                </>
              )}
            </Tabs.Content>
          </Box>
        </Tabs.Root>
      </Card>
    </>
  );
}
