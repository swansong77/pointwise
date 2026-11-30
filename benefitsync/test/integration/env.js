process.env.BS_DATABASE_URL = process.env.BS_TEST_DATABASE_URL || 'postgresql://pointwise:pointwise@localhost:5432/benefitsync_test?schema=public';
process.env.BS_MASTER_KEY = 'integration-master-key-benefit-0123456789abcdef';
process.env.BS_ADMIN_KEY = 'lsk_itadminbs1_0123456789abcdef0123456789abcdef';
process.env.BS_PUBLIC_URL = 'http://bs.test';
process.env.ROLE = 'api';
process.env.BS_REDIS_URL = '';
// a manual browser run waits live for an MFA code; five seconds here
process.env.BS_LIVE_MFA_SECONDS = '5';
