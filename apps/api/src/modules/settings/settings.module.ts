import { Module } from '@nestjs/common';
import { IssueSettingsRepository } from './issue-settings.repository.js';
import { KeywordSettingsRepository } from './keyword-settings.repository.js';
@Module({
  providers: [KeywordSettingsRepository, IssueSettingsRepository],
  exports: [KeywordSettingsRepository, IssueSettingsRepository],
})
export class SettingsModule {}
