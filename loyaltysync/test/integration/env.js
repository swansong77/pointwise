process.env.LS_DATABASE_URL = process.env.LS_TEST_DATABASE_URL || 'postgresql://pointwise:pointwise@localhost:5432/loyaltysync_test?schema=public';
process.env.LS_MASTER_KEY = 'integration-master-key-0123456789abcdef0123';
process.env.LS_ADMIN_KEY = 'lsk_itadminkey1_0123456789abcdef0123456789abcdef';
process.env.LS_PUBLIC_URL = 'http://ls.test';
process.env.ROLE = 'api';
process.env.LS_REDIS_URL = '';
// a manual browser run waits live for an MFA code; five seconds here
process.env.LS_LIVE_MFA_SECONDS = '5';
