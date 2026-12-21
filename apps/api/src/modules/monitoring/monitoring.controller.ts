import {
  localActions,
  type WorkspaceAction,
  workspaceActions,
} from '@app/shared/monitoring/application/workspace';
import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../../shared/errors/app-error.js';
import { CorrectionDto } from './dto/correction.dto.js';
import { MonitoringListDto, MonitoringScopeDto } from './dto/monitoring-query.dto.js';
import { HourlyOpinions } from './hourly-opinions.js';
import { HourlyWords } from './hourly-words.js';
import { IssueOpinions } from './issue-opinions.js';
import { KeywordOpinions } from './keyword-opinions.js';
import { MonitoringService } from './monitoring.service.js';
import { isLocalRequest, mutationScope, requestOriginScope } from './mutation-scope.js';

const issueId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);

@Controller(['api/v1/monitoring', 'api'])
export class MonitoringController {
  constructor(
    private readonly monitoring: MonitoringService,
    private readonly hourly: HourlyOpinions,
    private readonly hourlyWords: HourlyWords,
    private readonly keywords: KeywordOpinions,
    private readonly issues: IssueOpinions,
  ) {}
  // `events` is the address before issues replaced events; it answers the same for now.
  @Get(['issues', 'events']) issueList() {
    return this.issues.list();
  }
  @Get(['issues/:id', 'events/:id']) issueOpinions(@Param('id') id: string) {
    if (!issueId.safeParse(id).success) throw new AppError('NOT_FOUND', '없는 이슈입니다.', 404);
    return this.issues.read(id);
  }
  /** The old event address: the tournament issue registered for that occurrence. */
  @Get('events/:series/:occurrence') async eventOpinions(
    @Param('series') series: string,
    @Param('occurrence') occurrence: string,
  ) {
    const input = z
      .object({ series: issueId, occurrence: issueId })
      .safeParse({ series, occurrence });
    const id =
      input.success && (await this.issues.findTournament(input.data.series, input.data.occurrence));
    if (!id) throw new AppError('NOT_FOUND', '없는 이슈입니다.', 404);
    return this.issues.read(id);
  }
  @Put('issues') saveIssues(@Body() input: unknown, @Req() request: FastifyRequest) {
    mutationScope(request);
    return this.issues.save(input);
  }
  @Get('hourly') hourlyOpinions() {
    return this.hourly.read();
  }
  @Get('hourly/words') hourlyMentionedWords() {
    return this.hourlyWords.read();
  }
  @Get('keyword-opinions') keywordOpinions(@Query() query: Record<string, string>) {
    const day = z.iso.date();
    const input = z
      .object({
        from: day,
        to: day,
        target: z.string().max(100).optional(),
        sub: z.string().max(200).optional(),
        q: z.string().max(100).optional(),
      })
      .refine(({ from, to }) => from <= to, '시작일이 종료일보다 늦습니다.')
      .refine(
        ({ from, to }) => Date.parse(to) - Date.parse(from) <= 366 * 86_400_000,
        '기간은 1년까지 볼 수 있습니다.',
      )
      .safeParse(query);
    if (!input.success)
      throw new AppError(
        'INVALID_KEYWORD_QUERY',
        input.error.issues[0]?.message ?? '기간과 검색 조건을 확인해 주세요.',
        400,
      );
    return this.keywords.read(input.data);
  }
  @Get('classifications/request-state/:requestId') requestState(
    @Param('requestId') requestId: string,
    @Req() request: FastifyRequest,
  ) {
    mutationScope(request, true);
    return this.monitoring.requestState(z.string().uuid().parse(requestId));
  }
  @Post('refresh') refresh(@Req() request: FastifyRequest) {
    requestOriginScope(request);
    // Refresh reads completed DB projections; it never schedules collection.
    return { ok: true };
  }
  @Post('classifications/correct') correct(
    @Body() input: CorrectionDto,
    @Req() request: FastifyRequest,
  ) {
    return this.monitoring.correct(input, mutationScope(request));
  }
  @Post('actions/:action') action(
    @Param('action') action: string,
    @Body() input: unknown,
    @Req() request: FastifyRequest,
  ) {
    if (!(workspaceActions as readonly string[]).includes(action))
      throw new AppError('NOT_FOUND', '없는 작업입니다.', 404);
    const scope = mutationScope(request, localActions.has(action as WorkspaceAction));
    return this.monitoring.action(action, z.record(z.string(), z.unknown()).parse(input), scope);
  }
  @Get('source-keywords/status') sourceKeywordStatus() {
    return this.monitoring.sourceKeywordStatus();
  }
  @Get('workspace/:feature') workspace(
    @Param('feature') feature: string,
    @Query() query: Record<string, string>,
    @Req() request: FastifyRequest,
  ) {
    return this.monitoring.workspace(feature, query, isLocalRequest(request));
  }
  @Get('conversations/:id/classifications') options(@Param('id') id: string) {
    return this.monitoring.options(id);
  }
  @Get('overview') overview(@Query() query: MonitoringScopeDto) {
    return this.monitoring.overview(query);
  }
  @Get('conversations') conversations(@Query() query: MonitoringListDto) {
    return this.monitoring.conversations(query);
  }
  @Get('conversations/:id') detail(
    @Param('id') id: string,
    @Query('before') before: unknown,
    @Query('after') after: unknown,
    @Query('q') q: unknown,
  ) {
    const limit = z.enum(['15', '30']).default('15');
    return this.monitoring.detail(
      id,
      {
        before: Number(limit.parse(before)),
        after: Number(limit.parse(after)),
      },
      z.string().max(100).optional().parse(q),
    );
  }
  @Get('classifications') classifications(@Query() query: MonitoringListDto) {
    return this.monitoring.classifications(query);
  }
}
