import { Module } from '@nestjs/common';
import { EventSettingsRepository } from './event-settings.repository.js';
import { KeywordSettingsRepository } from './keyword-settings.repository.js';
@Module({
  providers: [KeywordSettingsRepository, EventSettingsRepository],
  exports: [KeywordSettingsRepository, EventSettingsRepository],
})
export class SettingsModule {}
