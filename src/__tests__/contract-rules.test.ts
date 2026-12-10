/**
 * Replays the validation cases of contract-rules.json, the canonical SDK contract fixtures
 * (sdks/contract in the Pushee repository, where the server test replays the same cases against
 * the real API). The plugin validates tags and custom events itself before it calls the native
 * SDKs; requests, retries and payload parsing happen in the Swift, Android and Web SDKs, which
 * replay the rest of the fixture in their own tests.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { validateCustomEvent } from '../events';
import { validateTags } from '../tags';
import type { TagValue } from '../types';

interface Rules {
  tags: { cases: { name: string; tags: Record<string, TagValue>; valid: boolean }[] };
  events: { cases: { name: string; event: { name: unknown; properties?: unknown; value?: unknown }; valid: boolean }[] };
}

const rules = JSON.parse(readFileSync(join(__dirname, 'contract', 'contract-rules.json'), 'utf8')) as Rules;

describe('contract fixtures: tag validation', () => {
  for (const c of rules.tags.cases) {
    it(c.name, () => {
      const run = () => validateTags(c.tags);
      if (c.valid) expect(run).not.toThrow();
      else expect(run).toThrow();
    });
  }
});

describe('contract fixtures: custom event validation', () => {
  for (const c of rules.events.cases) {
    it(c.name, () => {
      const run = () => validateCustomEvent(c.event.name, c.event.properties, c.event.value);
      if (c.valid) expect(run).not.toThrow();
      else expect(run).toThrow();
    });
  }
});
