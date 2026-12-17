// Values shared by fake-agent.mjs and the tests.
import { join } from 'node:path'

export const FAKE_AGENT = join(import.meta.dirname, 'fake-agent.mjs')
export const CLI = join(import.meta.dirname, '..', 'sgi-cli.mjs')

export const PASSWORD = 'hunter2'
export const GOOD_CODE = 'GOOD1'
export const ACCOUNT_NAME = 'canonical_name'
export const TOKEN_B64 = Buffer.from('fake-refresh-token').toString('base64')
