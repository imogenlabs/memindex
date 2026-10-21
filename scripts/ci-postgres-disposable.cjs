#!/usr/bin/env node
const pg = require('pg');

(async () => {
  const client = new pg.Client({ connectionString: process.env.MEMINDEX_TEST_POSTGRES_URL });
  await client.connect();
  try {
    for (const setting of ['fsync', 'synchronous_commit', 'full_page_writes']) {
      await client.query(`ALTER SYSTEM SET ${setting} = off`);
    }
    await client.query('SELECT pg_reload_conf()');
    for (let attempt = 0; attempt < 50; attempt++) {
      const check = new pg.Client({ connectionString: process.env.MEMINDEX_TEST_POSTGRES_URL });
      await check.connect();
      const { rows } = await check.query('SHOW fsync');
      await check.end();
      if (rows[0].fsync === 'off') return console.log('postgres test database: fsync off');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('postgres did not pick up fsync=off');
  } finally {
    await client.end();
  }
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
