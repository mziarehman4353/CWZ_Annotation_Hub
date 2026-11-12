const { test } = require('node:test');
const assert = require('node:assert/strict');
const { encrypt, decrypt } = require('../scripts/backup');
test('encrypted local recovery preserves submissions, decisions and audit events and detects tampering', () => {
  const bytes = Buffer.from(JSON.stringify({ projects:[{id:'p'}], research:{ p:{ submissions:[{id:'s',status:'submitted'}], answers:[{submission_id:'s',field_key:'intent',value:'A'}], decisions:[{id:'decision',value:'C',reason:'Expert review'}], events:[{type:'item_finalized'}] } } }));
  const backup = encrypt(bytes, 'A secure recovery password');
  assert.ok(!backup.includes('Expert review'));
  assert.deepEqual(decrypt(backup, 'A secure recovery password'), bytes);
  assert.throws(() => decrypt(backup, 'An incorrect recovery password'));
  const changed = JSON.parse(backup); changed.ciphertext = Buffer.from('tampered').toString('base64');
  assert.throws(() => decrypt(JSON.stringify(changed), 'A secure recovery password'));
});
