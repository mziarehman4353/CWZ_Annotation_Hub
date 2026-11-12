const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function key(password, salt) {
  if (typeof password !== 'string' || password.length < 12) throw new Error('Set BACKUP_PASSWORD to a strong password of at least 12 characters.');
  return crypto.scryptSync(password, salt, 32, { N: 32768, maxmem: 64 * 1024 * 1024 });
}
function encrypt(bytes, password) {
  JSON.parse(bytes.toString('utf8'));
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(password, salt), iv);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return JSON.stringify({ version: 1, algorithm: 'aes-256-gcm+scrypt', salt: salt.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), ciphertext: ciphertext.toString('base64') });
}
function decrypt(backup, password) {
  const data = JSON.parse(backup);
  if (data.version !== 1 || data.algorithm !== 'aes-256-gcm+scrypt') throw new Error('Unsupported backup format.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(password, Buffer.from(data.salt, 'base64')), Buffer.from(data.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(data.tag, 'base64'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(data.ciphertext, 'base64')), decipher.final()]);
  const store = JSON.parse(plaintext.toString('utf8'));
  if (!Array.isArray(store.projects)) throw new Error('Backup is not an Annotation Hub local store.');
  return plaintext;
}
function run(args) {
  const [action, source, destination] = args;
  if (!['create','restore','verify'].includes(action) || !source || (action !== 'verify' && !destination)) throw new Error('Usage: node scripts/backup.js create|restore SOURCE NEW_DESTINATION, or verify BACKUP');
  if (destination && fs.existsSync(destination)) throw new Error('Destination already exists. Restore to a new file so existing research is preserved.');
  const input = fs.readFileSync(path.resolve(source));
  const output = action === 'create' ? Buffer.from(encrypt(input, process.env.BACKUP_PASSWORD)) : decrypt(input, process.env.BACKUP_PASSWORD);
  if (action !== 'verify') {
    const target = path.resolve(destination); fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, output, { flag: 'wx', mode: 0o600 });
  }
  console.log(action === 'verify' ? 'Backup authenticated and validated.' : `Backup ${action === 'create' ? 'created' : 'restored'} successfully.`);
}
if (require.main === module) { try { run(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; } }
module.exports = { encrypt, decrypt };
