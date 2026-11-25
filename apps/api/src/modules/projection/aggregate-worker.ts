import { parentPort, workerData } from 'node:worker_threads';
import { type Dataset, koreanDay, summarize } from '@app/shared/monitoring/domain/model';
import { throughKey } from '@app/shared/monitoring/domain/time';

const { dataset, through } = workerData as { dataset: Dataset; through: string };
const targets = ['', ...dataset.targets.map((target) => target.name)];
const days = ['', ...new Set(dataset.conversations.map((item) => koreanDay(item.at)))];
const summaries = days.flatMap((day) =>
  targets.map((target) => ({
    day,
    target,
    body: summarize(dataset, { day, target }),
  })),
);
// Reports without a chosen day read every conversation through yesterday.
const reported = {
  ...dataset,
  conversations: dataset.conversations.filter((item) => koreanDay(item.at) <= through),
};
for (const target of targets)
  summaries.push({
    day: throughKey(through),
    target,
    body: summarize(reported, { day: '', target }),
  });
parentPort?.postMessage(summaries);
