const fs = require('fs');

function grab(src, name) {
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) throw new Error(`${name} missing`);
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); }
  }
  throw new Error(`${name} unbalanced`);
}

const s3 = fs.readFileSync('app/S3.gs', 'utf8');
const db = fs.readFileSync('app/Db.gs', 'utf8');
const RX = s3.match(/var S3_BUCKET_RX = ([^;]+);/)[1];

const sandbox = {};
const load = (code) => new Function('sandbox', `with (sandbox) { ${code}; return typeof s3BucketCheck_ !== 'undefined' ? 1 : 1 }`);
const factory = new Function(`
  ${'var S3_BUCKET_RX = ' + RX};
  ${grab(s3, 's3BucketCheck_')}
  ${grab(db, 'dig_')}
  ${grab(db, 'matches_')}
  return { s3BucketCheck_, matches_ };
`);
const { s3BucketCheck_, matches_ } = factory();

let pass = 0, fail = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label} -> ${JSON.stringify(got)}`);
  ok ? pass++ : fail++;
};
const throws = (label, fn, re) => {
  try { fn(); console.log(`FAIL ${label} did not throw`); fail++; }
  catch (e) { const ok = re.test(e.message); console.log(`${ok ? 'ok  ' : 'FAIL'} ${label} -> ${e.message}`); ok ? pass++ : fail++; }
};

// bucket names
eq('lowercase', s3BucketCheck_('Egytronic'), 'egytronic');
eq('dots and dashes', s3BucketCheck_(' img.2026-a '), 'img.2026-a');
throws('empty', () => s3BucketCheck_(''), /Missing "bucket"/);
throws('null', () => s3BucketCheck_(null), /Missing "bucket"/);
throws('too short', () => s3BucketCheck_('ab'), /too short/);
throws('too long', () => s3BucketCheck_('a'.repeat(64)), /too long/);
throws('starts with dash', () => s3BucketCheck_('-bad'), /must start and end/);
throws('space', () => s3BucketCheck_('my bucket'), /must start and end/);
throws('slash', () => s3BucketCheck_('a/b'), /must start and end/);
eq('63 chars ok', s3BucketCheck_('a'.repeat(63)).length, 63);

// filters: documented unprefixed operators must work, prefixed must keep working
const rows = [{ key: 'img/tn_a/1.png', size: 10 }, { key: 'doc/2.pdf', size: 20 }];
eq('contains unprefixed', rows.filter((r) => matches_(r, { key: { contains: 'img/' } })).length, 1);
eq('contains prefixed', rows.filter((r) => matches_(r, { key: { $contains: 'IMG/' } })).length, 1);
eq('gt unprefixed', rows.filter((r) => matches_(r, { size: { gt: 15 } })).length, 1);
eq('in unprefixed', rows.filter((r) => matches_(r, { size: { in: [10] } })).length, 1);
eq('ne prefixed', rows.filter((r) => matches_(r, { size: { $ne: 10 } })).length, 1);
eq('plain equality', rows.filter((r) => matches_(r, { size: 20 })).length, 1);
eq('unknown op still false', rows.filter((r) => matches_(r, { size: { wat: 20 } })).length, 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
