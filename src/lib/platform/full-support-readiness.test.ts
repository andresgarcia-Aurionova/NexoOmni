import { expect, it } from 'vitest'

import { FULL_TENANT_ACCESS_READY } from './full-support-readiness'

it('keeps full tenant access disabled while its implementation is incomplete', () => {
  expect(FULL_TENANT_ACCESS_READY).toBe(false)
})
