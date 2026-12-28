import { beforeEach } from 'vitest';
import { resetCoreBreaker } from '../src/core';
import { resetLiveBreaker } from '../src/live';

beforeEach(() => {
  resetCoreBreaker();
  resetLiveBreaker();
});
