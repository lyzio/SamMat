// Resets the admin password. In a container the new password goes to the container log:
//   podman exec sammat node reset-password.js
//   podman logs sammat
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const admin = require('./lib/adminpass');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'sammat.db');
if (!fs.existsSync(DB_PATH)) {
  console.error(`No database at ${DB_PATH}. Start SamMat first.`);
  process.exit(1);
}

// The server is process 1 in the container, so its output is the container log.
// Open it before changing anything: if the log cannot be written, the old password stays.
const inContainer = fs.existsSync('/run/.containerenv') || fs.existsSync('/.dockerenv');
let log = null;
if (inContainer) {
  try { log = fs.openSync('/proc/1/fd/1', 'a'); } catch (e) {
    console.error(`Cannot write to the container log (${e.message}). Nothing was changed.`);
    process.exit(1);
  }
}

const db = new Database(DB_PATH, { fileMustExist: true });
db.pragma('busy_timeout = 5000');
const password = admin.generate();
const line = `SamMat: the admin password was reset. New password: ${password}  (change it in /admin)\n`;
admin.save(db, password);
db.close();

if (log === null) {
  process.stdout.write(`Not in a container, so the password is shown here.\n${line}`);
} else {
  fs.writeSync(log, line);
  console.log('Done. The new password is in the container log (podman logs sammat).');
}
