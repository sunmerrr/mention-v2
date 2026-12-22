import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, ChevronDown, MessagesSquare, RefreshCw, Settings2 } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { ErrorBoundary } from 'react-error-boundary';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Toaster } from 'sonner';
import { isCombinedPath } from './combined-query';
import { GlobalRenderFailure, PageRenderFailure } from './components/RenderFailure';
import { ScrollMemory } from './components/ScrollMemory';
import { Pending } from './components/ui';
import {
  Badge,
  Box,
  Button,
  Callout,
  DesignSystemProvider,
  Flex,
  Select,
  Separator,
  Text,
} from './design-system';
import { useMenuOrigin } from './navigation';
import { api } from './queries';
import { useRuntime } from './runtime';
import { routeFeature } from './workspace-query';

const imports = {
  designSystem: () => import('./design-system/Catalog'),
  pokergosu: () => import('./pages/Pokergosu'),
  opinionBriefing: () => import('./pages/OpinionBriefing'),
  topics: () => import('./pages/TopicBriefing'),
  hourly: () => import('./pages/HourlyOpinions'),
  keywordOpinions: () => import('./pages/KeywordOpinions'),
  issues: () => import('./pages/Issues'),
  conversations: () => import('./pages/Conversations'),
  reviews: () => import('./pages/Reviews'),
  detail: () => import('./pages/Detail'),
  evidence: () => import('./pages/Evidence'),
  workspace: () => import('./pages/Workspace'),
};
const DesignSystemCatalog = lazy(imports.designSystem),
  OpinionBriefing = lazy(imports.opinionBriefing),
  TopicBriefing = lazy(imports.topics),
  HourlyOpinions = lazy(imports.hourly),
  KeywordOpinions = lazy(imports.keywordOpinions),
  Issues = lazy(imports.issues),
  Pokergosu = lazy(imports.pokergosu),
  Conversations = lazy(imports.conversations),
  Reviews = lazy(imports.reviews),
  Detail = lazy(imports.detail),
  Evidence = lazy(imports.evidence),
  Workspace = lazy(imports.workspace);
export async function preloadRoute(path: string) {
  if (isCombinedPath(path)) await imports.opinionBriefing();
  else if (path === '/trending') await imports.topics();
  else if (path === '/live') await imports.hourly();
  else if (path === '/keyword-opinions') await imports.keywordOpinions();
  else if (path === '/issues') await imports.issues();
  else if (path === '/design-system') await imports.designSystem();
  else if (
    path === '/pokergosu' ||
    path.startsWith('/pokergosu/') ||
    path === '/posts' ||
    path.startsWith('/posts/')
  )
    await imports.pokergosu();
  else if (routeFeature(path)) await imports.workspace();
  else if (path.startsWith('/conversations/')) await imports.detail();
  else if (path === '/reviews') await imports.reviews();
  else if (path === '/evidence') await imports.evidence();
  else if (path === '/conversations') await imports.conversations();
}
const navGroups: { label: string; Icon: typeof BarChart3; links: [string, string][] }[] = [
  {
    label: '분석·브리핑',
    Icon: BarChart3,
    links: [
      ['/', '종합 여론'],
      ['/kakao', '카톡 여론'],
      ['/pokergosu', '포커고수 여론'],
      ['/live', '실시간 여론'],
      // 키워드 여론 (/keyword-opinions) is hidden from the menu as the user asked; the page still opens.
      ['/issues', '이슈'],
      ['/trends', '동향 분석'],
      // 화제 브리핑 (/trending) is hidden from the menu as the user asked; the page itself still opens.
      // 일일 브리핑 (/briefing) is hidden from the menu for now; the page itself still opens.
    ],
  },
  {
    label: '대화·반응',
    Icon: MessagesSquare,
    links: [
      ['/conversations', '대화 목록'],
      ['/posts', '게시글 목록'],
      ['/reviews', '분류 검토'],
      ['/campaigns', '반응 관찰'],
      ['/responses', '반응 비교'],
      ['/messages', '메시지 기록'],
    ],
  },
  {
    label: '관리',
    Icon: Settings2,
    links: [
      ['/keywords', '키워드 관리'],
      ['/aliases', '새 별칭 후보'],
      ['/rooms', '수집 대상'],
      ['/guide', '카톡 가이드 관리'],
      ['/operations', '수집·백업'],
    ],
  },
];
const localMenuPaths = new Set(['/trends', '/aliases', '/campaigns', '/responses', '/guide']);
function NavigationGroup({ group }: { group: (typeof navGroups)[number] }) {
  const pathname = useMenuOrigin();
  const active =
    group.links.some(([path]) =>
      path === '/' ? pathname === '/' : pathname === path || pathname.startsWith(`${path}/`),
    ) ||
    (pathname === '/episode' && group.label === '대화·반응');
  const [open, setOpen] = useState(active);
  const activePath = active ? pathname : null;
  useEffect(() => {
    if (activePath !== null) setOpen(true);
  }, [activePath]);
  const Icon = group.Icon;
  return (
    <details
      className={`nav-section ${active ? 'has-active-page' : ''}`}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary aria-label={`${group.label} 메뉴`}>
        <Icon size={16} aria-hidden="true" />
        <span>{group.label}</span>
        <ChevronDown size={15} className="nav-section-chevron" aria-hidden="true" />
      </summary>
      <div className="nav-section-links">
        {group.links.map(([path, label]) => (
          <Link
            key={path}
            to={path}
            aria-current={pathname === path ? 'page' : undefined}
            className={`nav-item ${pathname === path ? 'active' : ''}`}
          >
            {label}
          </Link>
        ))}
      </div>
    </details>
  );
}
function PreviousConversation() {
  const { search } = useLocation();
  const id = new URLSearchParams(search).get('id');
  return (
    <Navigate replace to={id ? `/conversations/${encodeURIComponent(id)}` : '/conversations'} />
  );
}
function Refresh() {
  const client = useQueryClient();
  const { pathname } = useLocation();
  return (
    <Button
      size="1"
      color="gray"
      variant="ghost"
      onClick={async () => {
        if (
          (pathname.startsWith('/pokergosu/') && !pathname.startsWith('/pokergosu/keywords/')) ||
          pathname === '/posts' ||
          pathname.startsWith('/posts/')
        ) {
          await Promise.all([
            client.invalidateQueries({ queryKey: ['pokergosu'] }),
            client.invalidateQueries({ queryKey: ['pokergosu-summary'] }),
            client.invalidateQueries({ queryKey: ['pokergosu-post'] }),
          ]);
          return;
        }
        await api('/api/refresh', {});
        await client.invalidateQueries();
      }}
    >
      <RefreshCw size={13} />
      최신 데이터
    </Button>
  );
}
export function App() {
  return (
    <ErrorBoundary FallbackComponent={GlobalRenderFailure}>
      <WorkspaceApp />
    </ErrorBoundary>
  );
}
function WorkspaceApp() {
  const { writesEnabled, local } = useRuntime(),
    location = useLocation(),
    navigate = useNavigate(),
    menu = useMenuOrigin(),
    currentGroup = navGroups.find((group) => group.links.some(([path]) => path === menu)),
    currentPage = currentGroup?.links.find(([path]) => path === menu)?.[1],
    visibleNavGroups = navGroups.map((group) => ({
      ...group,
      links: group.links.filter(([path]) => local || !localMenuPaths.has(path)),
    }));
  return (
    <DesignSystemProvider>
      <ScrollMemory />
      <div className="workspace">
        <aside className="sidebar">
          <Link to="/" className="brand" aria-label="Mention 홈">
            <img className="brand-mark" src="/brand.svg" alt="" width="34" height="34" />
            <span className="brand-name">Mention</span>
          </Link>
          <Text size="1" color="gray" className="nav-caption">
            WORKSPACE
          </Text>
          <Box className="mobile-navigation">
            <Select.Root value={menu} onValueChange={navigate}>
              <Select.Trigger aria-label="페이지 이동" style={{ width: '100%' }}>
                {currentPage ??
                  (menu === '/bookmarks'
                    ? '중요 대화'
                    : menu === '/design-system'
                      ? '디자인 시스템'
                      : '현재 페이지')}
              </Select.Trigger>
              <Select.Content>
                {visibleNavGroups.map((group) => (
                  <Select.Group key={group.label}>
                    <Select.Label>{group.label}</Select.Label>
                    {group.links.map(([path, label]) => (
                      <Select.Item key={path} value={path}>
                        {label}
                      </Select.Item>
                    ))}
                  </Select.Group>
                ))}
              </Select.Content>
            </Select.Root>
          </Box>
          <nav aria-label="주 메뉴">
            {visibleNavGroups.map((group) => (
              <NavigationGroup key={group.label} group={group} />
            ))}
          </nav>
          <Box className="sidebar-bottom">
            <Separator size="4" mb="4" />
            <Text as="p" size="2" weight="medium">
              서비스의 이야기를 한곳에서
            </Text>
            <Text as="p" size="1" color="gray" mt="1">
              맥락을 읽고, 반응을 이해하세요.
            </Text>
            <Text as="p" size="1" color="gray" mt="4">
              수집 상태는{' '}
              <Link to="/operations" className="sidebar-link">
                수집·백업
              </Link>
              에서 확인하세요.
            </Text>
          </Box>
        </aside>
        <main className="main">
          <Flex justify="between" align="center" mb="6" className="workspace-bar">
            <Text size="1" color="gray">
              {currentGroup ? `${currentGroup.label} / ${currentPage}` : 'Mention'}
            </Text>
            <Flex align="center" gap="4">
              <Badge color={writesEnabled ? 'jade' : 'gray'} variant="soft">
                {writesEnabled ? '수정 가능' : '조회 전용'}
              </Badge>
              <Refresh />
            </Flex>
          </Flex>
          <ErrorBoundary resetKeys={[location.pathname]} FallbackComponent={PageRenderFailure}>
            <Suspense fallback={<Pending />}>
              <Routes>
                <Route path="/design-system" element={<DesignSystemCatalog />} />
                <Route path="/" element={<OpinionBriefing />} />
                <Route path="/kakao" element={<OpinionBriefing />} />
                <Route path="/combined" element={<OpinionBriefing />} />
                <Route path="/combined/:target" element={<OpinionBriefing />} />
                <Route path="/kakao/keywords/:target" element={<OpinionBriefing />} />
                <Route path="/pokergosu/keywords/:target" element={<OpinionBriefing />} />
                <Route path="/trending" element={<TopicBriefing />} />
                <Route path="/live" element={<HourlyOpinions />} />
                <Route path="/keyword-opinions" element={<KeywordOpinions />} />
                <Route path="/issues" element={<Issues />} />
                <Route path="/events" element={<Navigate replace to="/issues" />} />
                <Route path="/evidence" element={<Evidence />} />
                <Route path="/conversations" element={<Conversations />} />
                <Route path="/conversations/:id" element={<Detail />} />
                <Route path="/pokergosu" element={<OpinionBriefing />} />
                <Route path="/posts" element={<Pokergosu />} />
                <Route path="/posts/:id" element={<Pokergosu />} />
                <Route path="/pokergosu/:id" element={<Pokergosu />} />
                <Route path="/reviews" element={<Reviews />} />
                <Route path="/conversation" element={<PreviousConversation />} />
                {Object.keys({
                  keywords: 1,
                  rooms: 1,
                  guide: 1,
                  messages: 1,
                  trends: 1,
                  campaigns: 1,
                  responses: 1,
                  briefing: 1,
                  bookmarks: 1,
                  aliases: 1,
                  operations: 1,
                  episode: 1,
                }).map((path) => (
                  <Route key={path} path={`/${path}`} element={<Workspace />} />
                ))}
                <Route
                  path="*"
                  element={
                    <Callout.Root>
                      <Callout.Text>
                        찾을 수 없는 페이지입니다. <Link to="/">카톡 여론으로 돌아가기</Link>
                      </Callout.Text>
                    </Callout.Root>
                  }
                />
              </Routes>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
      <Toaster position="bottom-right" duration={3000} visibleToasts={5} expand richColors />
    </DesignSystemProvider>
  );
}
