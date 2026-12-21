import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Controller, Get, NotFoundException, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../../shared/config/index.js';
import { ForumService } from '../forum/forum.service.js';
import { MonitoringService } from '../monitoring/monitoring.service.js';
import { isLocalRequest } from '../monitoring/mutation-scope.js';
import { serializeBootstrap } from './web-state.js';

const pages = new Set([
  '/',
  '/design-system',
  '/combined',
  '/kakao',
  '/trending',
  '/live',
  '/keyword-opinions',
  '/issues',
  '/pokergosu',
  '/posts',
  '/conversations',
  '/evidence',
  '/reviews',
  '/keywords',
  '/rooms',
  '/guide',
  '/messages',
  '/trends',
  '/campaigns',
  '/responses',
  '/briefing',
  '/bookmarks',
  '/aliases',
  '/operations',
  '/episode',
]);
@Controller()
export class WebController {
  constructor(
    private readonly monitoring: MonitoringService,
    private readonly forum: ForumService,
  ) {}

  @Get(['/', '*'])
  async page(@Req() request: FastifyRequest, @Res() reply: FastifyReply) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/conversation') {
      const id = url.searchParams.get('id');
      url.searchParams.delete('id');
      const search = url.searchParams.toString();
      return reply.redirect(
        `${id ? `/conversations/${encodeURIComponent(id)}` : '/conversations'}${search ? `?${search}` : ''}`,
      );
    }
    // Events became issues; the old address keeps working.
    if (url.pathname === '/events') return reply.redirect('/issues');
    if (/^\/(photo|download)\//.test(url.pathname) || url.pathname === '/results.json') {
      const asset = await this.monitoring.asset(request.url);
      if (asset.disposition) reply.header('Content-Disposition', asset.disposition);
      return reply.type(asset.contentType).send(asset.bytes);
    }
    const webRoot = path.resolve(config.MENTION_WEB_ROOT);
    if (url.pathname === '/brand.svg' || /^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname)) {
      try {
        const file = path.join(webRoot, 'dist', url.pathname);
        const type = file.endsWith('.css')
          ? 'text/css'
          : file.endsWith('.svg')
            ? 'image/svg+xml'
            : file.endsWith('.js')
              ? 'application/javascript'
              : 'application/octet-stream';
        return reply.type(type).send(await readFile(file));
      } catch {
        return reply.code(404).send('Not found');
      }
    }
    if (
      !pages.has(url.pathname) &&
      !/^\/(?:combined|kakao\/keywords|pokergosu\/keywords)\/[^/]{1,600}$/u.test(url.pathname) &&
      !/^\/(?:conversations|posts|pokergosu)\/[a-zA-Z0-9_-]+$/.test(url.pathname)
    )
      throw new NotFoundException();
    const entry = await import(
      pathToFileURL(path.join(webRoot, 'dist-server/entry-server.mjs')).href
    );
    const queries = {
      overview: (scope: Parameters<MonitoringService['overview']>[0]) =>
        this.monitoring.overview(scope),
      conversations: (query: Parameters<MonitoringService['conversations']>[0]) =>
        this.monitoring.conversations(query),
      classifications: (query: Parameters<MonitoringService['classifications']>[0]) =>
        this.monitoring.classifications(query),
      detail: (id: string, q?: string) => this.monitoring.detail(id, undefined, q),
    };
    const local = isLocalRequest(request);
    const workspace = {
      read: (feature: string, search: string) =>
        this.monitoring.workspace(feature, Object.fromEntries(new URLSearchParams(search)), local),
    };
    const page = await entry.render(
      request.url,
      queries,
      config.MENTION_WRITES_ENABLED,
      workspace,
      local,
      {
        summary: () => this.forum.summary(),
        list: (query: Parameters<ForumService['list']>[0]) => this.forum.list(query),
        detail: (id: string) => this.forum.detail(id),
      },
      { read: (scope: Parameters<ForumService['combined']>[0]) => this.forum.combined(scope) },
      {
        read: (scope: Parameters<ForumService['topicBriefing']>[0]) =>
          this.forum.topicBriefing(scope),
      },
    );
    const state = serializeBootstrap(page.state);
    const template = await readFile(path.join(webRoot, 'dist/index.html'), 'utf8');
    const html = template
      .replace('<!--app-html-->', () => page.html)
      .replace(
        '<!--app-state-->',
        () => `<script id="mention-state" type="application/json">${state}</script>`,
      );
    return reply.header('Cache-Control', 'private, no-store').type('text/html').send(html);
  }
}
