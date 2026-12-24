import { verify, reverify } from './verification.mjs';

const [mode, repo, base, head, tree, extraJson = '[]', skip = 'false'] = process.argv.slice(2);
try {
  const extra = JSON.parse(Buffer.from(extraJson,'base64').toString('utf8'));
  if (mode === 'verify') {
    const result = await verify(repo, base, head, tree, extra, skip === 'true');
    console.log(JSON.stringify({ status: result.status, tree: result.tree, audit: result.audit }));
  } else if (mode === 'reverify') {
    const result = await reverify(repo, base, tree, extra);
    console.log(JSON.stringify({ status: result.status, tree: result.tree, audit: result.audit }));
  } else throw new Error('Expected verify or reverify.');
} catch (error) {
  console.error(error.stack || String(error));
  process.exitCode = 1;
}
